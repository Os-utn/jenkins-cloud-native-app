variable "environment" {
  type = string
}

variable "vpc_id" {
  type = string
}

variable "subnet_ids" {
  type = list(string)
}

variable "security_groups" {
  description = "Security groups con permiso de acceso a Redis"
  type        = list(string)
}

variable "node_type" {
  type    = string
  default = "cache.t3.micro"
}

variable "num_nodes" {
  type    = number
  default = 1
}
