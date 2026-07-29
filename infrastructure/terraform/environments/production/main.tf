# Root module del ambiente production.
# El pipeline hace: terraform init -backend-config="bucket=..." -backend-config="key=..."
terraform {
  required_version = ">= 1.5"

  backend "s3" {}

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.0"
    }
  }
}

module "stack" {
  source = "../.."

  environment = "production"
  aws_region  = var.aws_region

  db_name     = var.db_name
  db_user     = var.db_user
  db_password = var.db_password
}

output "cluster_endpoint" {
  value = module.stack.cluster_endpoint
}

output "rds_endpoint" {
  value = module.stack.rds_endpoint
}

output "redis_endpoint" {
  value = module.stack.redis_endpoint
}
