# Módulo referenciado por main.tf; el PDF no lo lista en la estructura pero es requerido
resource "aws_elasticache_subnet_group" "this" {
  name       = "jenkins-cloud-native-app-${var.environment}"
  subnet_ids = var.subnet_ids
}

resource "aws_security_group" "this" {
  name        = "jenkins-cloud-native-app-redis-${var.environment}-sg"
  description = "Acceso a Redis desde el cluster EKS"
  vpc_id      = var.vpc_id

  ingress {
    from_port       = 6379
    to_port         = 6379
    protocol        = "tcp"
    security_groups = var.security_groups
  }

  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }

  tags = {
    Environment = var.environment
  }
}

resource "aws_elasticache_replication_group" "this" {
  replication_group_id = "jenkins-cna-${var.environment}"
  description          = "Redis para jenkins-cloud-native-app (${var.environment})"

  engine         = "redis"
  engine_version = "7.0"
  node_type      = var.node_type

  num_cache_clusters = var.num_nodes

  subnet_group_name  = aws_elasticache_subnet_group.this.name
  security_group_ids = [aws_security_group.this.id]

  automatic_failover_enabled = var.num_nodes > 1
  at_rest_encryption_enabled = true

  tags = {
    Environment = var.environment
  }
}
