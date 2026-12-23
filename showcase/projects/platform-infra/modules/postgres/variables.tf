variable "name" { type = string }
variable "instance_class" { type = string }
variable "storage_gb" { type = number }

variable "max_storage_gb" {
  description = "Upper limit for storage autoscaling. 0 turns it off."
  type        = number
  default     = 0
}
