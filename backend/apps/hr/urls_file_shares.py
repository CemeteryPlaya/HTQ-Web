"""Маршруты «Поделиться» файлом отдела (волна 2, R2.3а, спека §2.3) под
/api/hr/v1/ — подключаются из ``urls.py``.

Вьюхи — строго ``from . import views_file_shares as views``: сторож
``apps/access/tests/test_gate.py`` находит ручки по ссылкам ``views.<имя>``.
Обе записи каждого пути — со слешем и без (``APPEND_SLASH = False``).
"""

from django.urls import path

from . import views_file_shares as views

urlpatterns = [
    path("department-files/share-recipients", views.department_file_share_recipients),
    path("department-files/share-recipients/", views.department_file_share_recipients),
    path("department-files/shared-with-me", views.department_files_shared_with_me),
    path("department-files/shared-with-me/", views.department_files_shared_with_me),
    path("department-files/<int:file_id>/shares", views.department_file_shares),
    path("department-files/<int:file_id>/shares/", views.department_file_shares),
    path("department-file-shares", views.department_file_shares_list),
    path("department-file-shares/", views.department_file_shares_list),
    path("department-file-shares/<int:share_id>", views.department_file_share_revoke),
    path("department-file-shares/<int:share_id>/", views.department_file_share_revoke),
    path("shared-files/<str:token>", views.shared_file_by_token),
    path("shared-files/<str:token>/", views.shared_file_by_token),
    path("public/files/<str:token>", views.public_shared_file),
    path("public/files/<str:token>/", views.public_shared_file),
]
