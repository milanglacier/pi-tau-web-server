resource "kubernetes_deployment_v1" "this" {
  metadata { name = var.name }
  spec {
    replicas = var.replicas
    selector { match_labels = { app = var.name } }
    template {
      metadata { labels = { app = var.name } }
      spec {
        container {
          name  = var.name
          image = var.image
        }
      }
    }
  }
}
