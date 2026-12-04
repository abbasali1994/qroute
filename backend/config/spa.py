"""Serve the built React app's index.html so the whole product ships as one service."""

from django.conf import settings
from django.http import HttpResponse, HttpResponseNotFound


def spa_index(request):
    index = settings.FRONTEND_DIST / "index.html"
    if not index.exists():
        return HttpResponseNotFound("Frontend not built. Run `npm run build` in frontend/ or use the Vite dev server.")
    return HttpResponse(index.read_text(), content_type="text/html")
