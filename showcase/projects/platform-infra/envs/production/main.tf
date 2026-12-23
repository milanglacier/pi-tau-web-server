module "database" {
  source = "../../modules/postgres"

  name           = "bookings-production"
  instance_class = "db.r7g.large"
  storage_gb     = 400
  max_storage_gb = 1000
}

module "api" {
  source = "../../modules/service"

  name     = "bookings-api"
  image    = var.api_image
  replicas = 6
}
