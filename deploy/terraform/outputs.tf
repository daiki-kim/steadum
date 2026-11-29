output "production_ipv4" {
  value = aws_lightsail_static_ip.steadum.ip_address
}

output "backup_bucket" {
  value = aws_s3_bucket.backups.id
}

output "backup_iam_user" {
  value = aws_iam_user.backup.name
}

output "legacy_production_domain" {
  description = "Pre-migration Production hostname; null once the legacy record is retired."
  value       = one(aws_route53_record.production[*].fqdn)
}

output "production_domain" {
  description = "Production hostname served from the steadum.com hosted zone."
  value       = one(aws_route53_record.steadum_production[*].fqdn)
}

output "steadum_zone_id" {
  value = aws_route53_zone.steadum.zone_id
}

output "steadum_zone_name_servers" {
  description = "Delegate these four nameservers at the registrar before the cutover."
  value       = aws_route53_zone.steadum.name_servers
}

output "monthly_compute_usd" {
  description = "Review aid only; confirm current AWS pricing before approval."
  value       = "See the selected Lightsail bundle in the generated plan."
}
