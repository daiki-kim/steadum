variable "aws_region" {
  description = "AWS region for the single Production environment."
  type        = string
  default     = "ap-northeast-1"
}

variable "aws_profile" {
  description = "Optional local AWS CLI profile for the operator running Terraform. Leave unset to use the default credential chain."
  type        = string
  nullable    = true
  default     = null
}

variable "route53_zone_name" {
  description = "Public Route 53 hosted zone for the Production apex. Terraform creates this zone; registrar delegation is a human step."
  type        = string
  default     = "steadum.com."
}

variable "production_domain" {
  description = "Fully-qualified Production hostname managed in the route53_zone_name zone."
  type        = string
  default     = "steadum.com."
}

variable "legacy_route53_zone_name" {
  description = "Pre-migration public Route 53 hosted zone. Read through a data source and never modified by this configuration."
  type        = string
  default     = "daiki-kim.com."
}

variable "legacy_production_domain" {
  description = "Pre-migration Production hostname served from the legacy_route53_zone_name zone."
  type        = string
  default     = "steadum.daiki-kim.com."
}

variable "enable_production_record" {
  description = "Publish the production_domain A record. Harmless before delegation; the record only resolves once the registrar points at this zone."
  type        = bool
  default     = true
}

variable "enable_legacy_production_record" {
  description = "Keep the legacy_production_domain A record, and with it the data.aws_route53_zone.legacy lookup. Change this default to false in a reviewed pull request (never in terraform.tfvars, which is git-ignored and therefore invisible to reviewers) after the steadum.com cutover has been verified."
  type        = bool
  default     = true
}

variable "backup_iam_user_name" {
  description = "Dedicated IAM user name for host-to-S3 Production backups."
  type        = string
  default     = "steadum-production-backup"
}

variable "availability_zone" {
  description = "Lightsail availability zone."
  type        = string
  default     = "ap-northeast-1a"
}

variable "instance_blueprint_id" {
  description = "Pinned Lightsail OS blueprint. Update only through a reviewed plan."
  type        = string
  default     = "ubuntu_24_04"
}

variable "instance_bundle_id" {
  description = "Lightsail size; the plan output is the authoritative cost review."
  type        = string
  default     = "small_3_0"
}

variable "backup_retention_days" {
  type    = number
  default = 35
  validation {
    condition     = var.backup_retention_days >= 7
    error_message = "Production backups must be retained for at least seven days."
  }
}

variable "operator_cidrs" {
  description = "IPv4 CIDRs allowed to reach SSH (22/tcp) besides the Lightsail browser SSH client: the operator's own public addresses, normally single /32s. Set only in the git-ignored terraform.tfvars; there is deliberately no default, so a missing value fails the plan instead of opening SSH."
  type        = list(string)
  nullable    = false

  validation {
    condition     = length(var.operator_cidrs) > 0
    error_message = "operator_cidrs must list at least one operator address (browser SSH alone is not enough to recover if the Lightsail console is unavailable)."
  }

  validation {
    condition = alltrue([
      for cidr in var.operator_cidrs :
      can(regex("^[0-9]{1,3}(\\.[0-9]{1,3}){3}/[0-9]{1,2}$", cidr)) &&
      try(cidr == "${cidrhost(cidr, 0)}/${split("/", cidr)[1]}", false)
    ])
    error_message = "Every operator_cidrs entry must be an IPv4 network address in CIDR form, such as 203.0.113.7/32 (host bits must be zero)."
  }

  validation {
    condition = alltrue([
      for cidr in var.operator_cidrs :
      try(tonumber(split("/", cidr)[1]) >= 16, false)
    ])
    error_message = "operator_cidrs must not open SSH to the world: 0.0.0.0/0 and any prefix shorter than /16 are rejected."
  }
}
