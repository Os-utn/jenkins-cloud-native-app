variable "aws_region" {
  type    = string
  default = "us-east-1"
}

variable "db_name" {
  type    = string
  default = "appdb"
}

variable "db_user" {
  type    = string
  default = "appuser"
}

variable "db_password" {
  description = "Pasar vía TF_VAR_db_password (Vault/credenciales de Jenkins) — nunca versionado"
  type        = string
  sensitive   = true
}
