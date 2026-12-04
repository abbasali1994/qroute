from django.urls import include, path, re_path

from .spa import spa_index

urlpatterns = [
    path("api/", include("routing.urls")),
    # Everything else is the React single-page app (built into frontend/dist).
    re_path(r"^(?!api/|static/).*$", spa_index),
]
