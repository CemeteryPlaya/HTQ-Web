"""Маршруты досок задач ``/api/tasks/v1/boards…``, ``tasks/<id>/move`` и
``tasks/<id>/seen`` (канбан, этап 2, S2-25).

Подключается из ``urls.py`` через ``include``. ``APPEND_SLASH = False``:
каждый путь — в обоих написаниях. У личной доски параметров пути нет —
владелец только из токена (мастер-план §5.4).
"""

from django.urls import path

from . import views_boards as views

urlpatterns = [
    path("boards", views.boards_list),
    path("boards/", views.boards_list),
    path("boards/personal", views.personal_board),
    path("boards/personal/", views.personal_board),
    path("boards/personal/summary", views.personal_summary),
    path("boards/personal/summary/", views.personal_summary),
    path("boards/departments/<int:department_id>", views.department_board),
    path("boards/departments/<int:department_id>/", views.department_board),
    path("boards/projects/<int:project_id>", views.project_board),
    path("boards/projects/<int:project_id>/", views.project_board),
    path("tasks/<int:task_id>/move", views.task_move),
    path("tasks/<int:task_id>/move/", views.task_move),
    path("tasks/<int:task_id>/seen", views.task_seen),
    path("tasks/<int:task_id>/seen/", views.task_seen),
]
