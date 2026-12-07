from django.urls import path

from . import views

urlpatterns = [
    # token/, token/refresh/ — frontend call sites (frontend/src/api/users.ts,
    # frontend/src/api/client.ts) both send a trailing slash; APPEND_SLASH=False
    # means Django never adds one on its own, so only these exact spellings
    # are registered (no bare-no-slash alias needed, unlike the cms app's
    # detail routes — nothing in the frontend calls these without one).
    path("token/", views.obtain_token),
    path("token/refresh/", views.refresh_token),
    # profile/me + profile/ alias — confirmed frontend call sites use
    # 'profile/me' (frontend/src/api/users.ts, useActiveProfile.ts,
    # Settings.tsx, MyProfile.tsx, ConferencePage.tsx, hr/*.tsx); '/' alias
    # kept for source parity (services/user/app/api/v1/profile.py registers
    # both) even though nothing in the SPA calls it today.
    path("profile/me", views.profile_me),
    path("profile/", views.profile_me),
    # change-password/ — frontend calls WITH a trailing slash
    # (Settings.tsx, ForcePasswordChange.tsx); bare spelling kept for parity
    # with the FastAPI source's dual @router.post registration.
    path("profile/change-password", views.change_password),
    path("profile/change-password/", views.change_password),
    path("profile/avatar", views.remove_avatar),
    path("profile/avatar/", views.remove_avatar),
    # register/, pending-registrations/*, admin/users/* — Task 2.4.
    # Confirmed frontend call sites (frontend/src/pages/Register.tsx,
    # AdminRegistrations.tsx, AdminUsers.tsx, components/admin/
    # UserEditDialog.tsx, components/Header.tsx) all use these exact
    # spellings with a trailing slash; APPEND_SLASH=False means no
    # no-slash alias is registered (nothing in the frontend calls one).
    path("register/", views.register),
    path("pending-registrations/", views.pending_registrations),
    path("pending-registrations/<int:user_id>/approve/", views.approve_registration),
    path("pending-registrations/<int:user_id>/reject/", views.reject_registration),
    path("admin/users/", views.admin_users_collection),
    path("admin/users/<int:user_id>/set-password/", views.admin_set_password),
    path("admin/users/<int:user_id>/", views.admin_user_detail),
    # client-errors, client-events — Task 2.5. Public/optional-JWT telemetry
    # sinks (frontend/src/lib/telemetry.ts calls these WITHOUT a trailing
    # slash); the FastAPI original
    # (services/user/app/api/v1/client_errors.py) registers both spellings
    # for each, so both are reproduced here too.
    path("client-errors", views.ingest_client_error),
    path("client-errors/", views.ingest_client_error),
    path("client-events", views.ingest_user_action),
    path("client-events/", views.ingest_user_action),
    # page-views — статистика открытий страниц (волна 6, п.4). Фронт
    # (frontend/src/lib/pageViews/pageViews.ts) зовёт БЕЗ хвостового «/»;
    # второе написание — как у соседей выше.
    path("page-views", views.record_page_view),
    path("page-views/", views.record_page_view),
    # users/options/ — Task 2.5. Any-authenticated-user picker endpoint
    # (services/user/app/api/v1/users.py); no frontend call site exists yet
    # (grepped 'users/options' across frontend/src — nothing), ported for
    # contract parity per the task brief.
    path("users/options/", views.list_user_options),
]
