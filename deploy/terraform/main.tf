# Gated on the same toggle as aws_route53_record.production below. An ungated
# data source is still evaluated after the record's count reaches zero, so every
# later plan would keep depending on the legacy zone existing and would fail with
# "no matching Route53Zone found" the moment that zone is cleaned up.
data "aws_route53_zone" "legacy" {
  count        = var.enable_legacy_production_record ? 1 : 0
  name         = var.legacy_route53_zone_name
  private_zone = false
}

locals {
  # Only Caddy is published on the host (deploy/production/compose.yaml): HTTP
  # for the ACME challenge and redirect, HTTPS over TCP and HTTP/3 over UDP. The
  # app and PostgreSQL stay on internal Docker networks, so no 8080/3000/5432.
  #
  # SSH (22/tcp) is reachable only from the operator's own IPv4 addresses
  # (var.operator_cidrs, set in the git-ignored terraform.tfvars) and from the
  # Lightsail console's browser SSH client ("lightsail-connect"), which stays
  # usable when the operator's home IP changes.
  #
  # The instance is IPv4-only (ip_address_type below), so no port has an IPv6
  # rule. An empty ipv6_cidrs cannot express "closed" on a dual-stack instance:
  # the provider omits an empty set from the API call and the attribute is
  # Optional+Computed, so whatever Lightsail filled in would never show in a
  # plan. Without an IPv6 address there is nothing for such a rule to open.
  world_ipv4 = ["0.0.0.0/0"]
  public_ports = [
    { protocol = "tcp", from_port = 22, to_port = 22, cidrs = var.operator_cidrs, ipv6_cidrs = [], cidr_list_aliases = ["lightsail-connect"] },
    { protocol = "tcp", from_port = 80, to_port = 80, cidrs = local.world_ipv4, ipv6_cidrs = [], cidr_list_aliases = [] },
    { protocol = "tcp", from_port = 443, to_port = 443, cidrs = local.world_ipv4, ipv6_cidrs = [], cidr_list_aliases = [] },
    { protocol = "udp", from_port = 443, to_port = 443, cidrs = local.world_ipv4, ipv6_cidrs = [], cidr_list_aliases = [] },
  ]

  # Every statement of the backup user's policy only works from the host's
  # static IP, so a leaked access key is useless anywhere else. This relies on
  # the host reaching S3 over IPv4 through the default regional endpoint: do not
  # enable the S3 dual-stack endpoint (use_dualstack_endpoint) for the AWS CLI on
  # the host, or every backup upload fails with AccessDenied.
  backup_source_ip = ["${aws_lightsail_static_ip.steadum.ip_address}/32"]

  # Applies only when an instance is created (ignore_changes below). The backup
  # units are embedded so a new host gets the same timer as deploy/production.
  user_data = templatefile("${path.module}/user-data.sh.tftpl", {
    backup_service = file("${path.module}/../production/steadum-backup.service")
    backup_timer   = file("${path.module}/../production/steadum-backup.timer")
  })
}

resource "aws_lightsail_instance" "steadum" {
  name              = "steadum-production-instance"
  availability_zone = var.availability_zone
  blueprint_id      = var.instance_blueprint_id
  bundle_id         = var.instance_bundle_id
  # IPv4 only: the DNS publishes only A records, and without an IPv6 address no
  # firewall rule can expose SSH over IPv6 (see local.public_ports). Changing it
  # is an in-place update (SetIpAddressType), never a replacement.
  ip_address_type = "ipv4"
  user_data       = local.user_data

  lifecycle {
    prevent_destroy = true
    ignore_changes  = [user_data]
  }
}

resource "aws_lightsail_static_ip" "steadum" {
  name = "steadum-production"

  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_lightsail_static_ip_attachment" "steadum" {
  static_ip_name = aws_lightsail_static_ip.steadum.name
  instance_name  = aws_lightsail_instance.steadum.name
}

resource "aws_lightsail_instance_public_ports" "steadum" {
  instance_name = aws_lightsail_instance.steadum.name

  dynamic "port_info" {
    for_each = local.public_ports
    content {
      protocol          = port_info.value.protocol
      from_port         = port_info.value.from_port
      to_port           = port_info.value.to_port
      cidrs             = port_info.value.cidrs
      ipv6_cidrs        = port_info.value.ipv6_cidrs
      cidr_list_aliases = port_info.value.cidr_list_aliases
    }
  }
}

resource "aws_s3_bucket" "backups" {
  bucket_prefix = "steadum-production-backups-"
  force_destroy = false

  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_s3_bucket_public_access_block" "backups" {
  bucket                  = aws_s3_bucket.backups.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_ownership_controls" "backups" {
  bucket = aws_s3_bucket.backups.id

  rule {
    object_ownership = "BucketOwnerEnforced"
  }
}

resource "aws_s3_bucket_policy" "backups" {
  bucket = aws_s3_bucket.backups.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Sid       = "DenyInsecureTransport"
      Effect    = "Deny"
      Principal = "*"
      Action    = "s3:*"
      Resource  = [aws_s3_bucket.backups.arn, "${aws_s3_bucket.backups.arn}/*"]
      Condition = {
        Bool = {
          "aws:SecureTransport" = "false"
        }
      }
    }]
  })
}

resource "aws_s3_bucket_server_side_encryption_configuration" "backups" {
  bucket = aws_s3_bucket.backups.id
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
    bucket_key_enabled = true
  }
}

resource "aws_s3_bucket_versioning" "backups" {
  bucket = aws_s3_bucket.backups.id
  versioning_configuration {
    status = "Enabled"
  }
}

resource "aws_s3_bucket_lifecycle_configuration" "backups" {
  depends_on = [aws_s3_bucket_versioning.backups]
  bucket     = aws_s3_bucket.backups.id
  rule {
    id     = "expire-old-backups"
    status = "Enabled"
    filter {
      prefix = "postgres/"
    }
    expiration {
      days = var.backup_retention_days
    }
    # Backup keys are unique (timestamped), so a noncurrent version only exists once a backup has
    # expired or been deleted. Keeping it for a day bounds how long deleted data survives in S3 to
    # backup_retention_days + 1; the withdrawal copy promises "about 5 weeks" (SEC-7,
    # tests/unit/release/backup-retention-copy.test.ts checks the two agree).
    noncurrent_version_expiration {
      noncurrent_days = 1
    }
    # An interrupted `aws s3 cp` leaves invisible, billed parts behind.
    abort_incomplete_multipart_upload {
      days_after_initiation = 7
    }
  }
}

resource "aws_route53_zone" "steadum" {
  name    = var.route53_zone_name
  comment = "Steadum Production apex domain. Delegation from the registrar is performed by an operator."

  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_route53_record" "production" {
  count   = var.enable_legacy_production_record ? 1 : 0
  zone_id = data.aws_route53_zone.legacy[0].zone_id
  name    = var.legacy_production_domain
  type    = "A"
  ttl     = 300
  records = [aws_lightsail_static_ip.steadum.ip_address]
}

# The legacy record predates the steadum.com migration and was created without
# count; this keeps the existing object in place instead of replacing it. Delete
# this block together with setting enable_legacy_production_record = false: once
# the count is zero the destination instance leaves the configuration and
# Terraform refuses to plan ("Moved resource instances excluded by
# refactoring"). See the retirement step in
# docs/deployment.md.
moved {
  from = aws_route53_record.production
  to   = aws_route53_record.production[0]
}

resource "aws_route53_record" "steadum_production" {
  count   = var.enable_production_record ? 1 : 0
  zone_id = aws_route53_zone.steadum.zone_id
  name    = var.production_domain
  type    = "A"
  ttl     = 300
  records = [aws_lightsail_static_ip.steadum.ip_address]
}

resource "aws_iam_user" "backup" {
  name = var.backup_iam_user_name

  tags = {
    Purpose = "steadum-production-s3-backup"
  }
}

resource "aws_iam_user_policy" "backup" {
  name = "steadum-production-backup"
  user = aws_iam_user.backup.name

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid      = "GetBackupBucketLocation"
        Effect   = "Allow"
        Action   = ["s3:GetBucketLocation"]
        Resource = aws_s3_bucket.backups.arn
        Condition = {
          IpAddress = { "aws:SourceIp" = local.backup_source_ip }
        }
      },
      {
        Sid      = "ListBackupPrefix"
        Effect   = "Allow"
        Action   = ["s3:ListBucket"]
        Resource = aws_s3_bucket.backups.arn
        Condition = {
          StringLike = {
            "s3:prefix" = ["postgres", "postgres/*"]
          }
          IpAddress = { "aws:SourceIp" = local.backup_source_ip }
        }
      },
      {
        Sid      = "WriteBackups"
        Effect   = "Allow"
        Action   = ["s3:PutObject"]
        Resource = "${aws_s3_bucket.backups.arn}/postgres/*"
        Condition = {
          StringEquals = {
            "s3:x-amz-server-side-encryption" = "AES256"
          }
          IpAddress = { "aws:SourceIp" = local.backup_source_ip }
        }
      },
      {
        Sid      = "AbortBackupMultipartUploads"
        Effect   = "Allow"
        Action   = ["s3:AbortMultipartUpload"]
        Resource = "${aws_s3_bucket.backups.arn}/postgres/*"
        Condition = {
          IpAddress = { "aws:SourceIp" = local.backup_source_ip }
        }
      }
    ]
  })
}
