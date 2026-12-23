module "database" {
  source = "../../modules/postgres"

  name           = "bookings-staging"
  instance_class = "db.t4g.medium"
  storage_gb     = 100
}

module "api" {
  source = "../../modules/service"

  name     = "bookings-api"
  image    = var.api_image
  replicas = 2
}
