/**
 * Канбан-доски задач — сквозные сценарии этапа 6 (мастер-план канбана §9,
 * план S6, решение F-03): личная доска, окно карточки, чек-лист, перенос в
 * чужой отдел, доска чужого отдела у ОД, запросы доступа «на исполнение» и
 * «на владение», блок «Мои задачи» в профиле.
 *
 *   ./scripts/bpp-e2e-seed.sh
 *   cd frontend && npx playwright test tests/e2e/42_tasks_boards.spec.ts --project=chromium
 *
 * Пилот — холдинг `hi-tech-group` (`group.localhost:3000`). Каждый сценарий
 * заводит свои задачи через API с уникальными названиями.
 */
import type { Page } from "@playwright/test";

import {
  Api, FIN, OPS, cardDialog, cardIn, column, dragHandle, expect, openAs, openBoard, openProfileTasks,
  scenario, uniq,
} from "./tasks_fixtures";

/** Перенос клавиатурой @hello-pangea/dnd: пробел — поднять, стрелка — в
 * соседнюю колонку, пробел — положить. Между нажатиями — пауза: библиотека
 * поднимает карточку и меряет колонки асинхронно. */
async function dragRight(page: Page, status: string, summary: string) {
  await dragHandle(page, status, summary).focus();
  for (const key of ["Space", "ArrowRight", "Space"]) {
    await page.keyboard.press(key);
    await page.waitForTimeout(400);
  }
}

/** Запросить доступ из окна карточки. */
async function requestAccess(page: Page, kind: "на исполнение" | "на владение") {
  await cardDialog(page).getByRole("button", { name: "Запросить доступ" }).click();
  const ask = page.getByRole("dialog", { name: "Запросить доступ к задаче" });
  await ask.getByText(`Доступ ${kind}`).click();
  await ask.getByRole("button", { name: "Отправить запрос" }).click();
  await expect(ask).toBeHidden();
}

scenario("личная доска: перенос в «В работе» и порядок переживают обновление", async (browser) => {
  const economist = await Api.as("economist");
  const fin = await economist.departmentId(FIN);
  const tag = uniq();
  const moved = await economist.createTask({ summary: `E2E перенос ${tag}`, department_id: fin,
    assignee_id: economist.userId });
  const staying = await economist.createTask({ summary: `E2E уже в работе ${tag}`, department_id: fin,
    assignee_id: economist.userId });
  await economist.move(staying.id, "in_progress");

  const { page } = await openAs(browser, "economist");
  await openBoard(page, "/tasks/board");
  await expect(cardIn(page, "todo", moved.summary)).toBeVisible();
  await expect(cardIn(page, "in_progress", staying.summary)).toBeVisible();

  await dragRight(page, "todo", moved.summary);
  await expect(cardIn(page, "in_progress", moved.summary)).toBeVisible();
  const order = async () => (await column(page, "in_progress").getByTestId(/^board-card-/).allInnerTexts())
    .map((text) => (text.includes(moved.summary) ? "moved" : text.includes(staying.summary) ? "staying" : null))
    .filter(Boolean);
  const before = await order();
  expect(before).toHaveLength(2);

  await openBoard(page, "/tasks/board");
  await expect(cardIn(page, "in_progress", moved.summary)).toBeVisible();
  expect(await order()).toEqual(before);
  await economist.dispose();
});

scenario("окно карточки: ?card= по ссылке, «назад» и Esc закрывают", async (browser) => {
  const economist = await Api.as("economist");
  const fin = await economist.departmentId(FIN);
  const task = await economist.createTask({ department_id: fin, assignee_id: economist.userId });

  const { page } = await openAs(browser, "economist");
  await openBoard(page, "/tasks/board");
  await cardIn(page, "todo", task.summary).click();
  await expect(cardDialog(page)).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`[?&]card=${task.id}`));
  await page.goBack();
  await expect(cardDialog(page)).toBeHidden();
  await expect(page).not.toHaveURL(/card=/);

  await page.goto(`/tasks/board?card=${task.id}`);
  await expect(cardDialog(page).getByText(task.summary).first()).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(cardDialog(page)).toBeHidden();
  await expect(page).not.toHaveURL(/card=/);
  await economist.dispose();
});

scenario("чек-лист: пункты, отметка, прогресс и запись в ленте", async (browser) => {
  const economist = await Api.as("economist");
  const fin = await economist.departmentId(FIN);
  const task = await economist.createTask({ department_id: fin, assignee_id: economist.userId });

  const { page } = await openAs(browser, "economist");
  await page.goto(`/tasks/board?card=${task.id}`);
  const dialog = cardDialog(page);
  await dialog.getByRole("button", { name: "Чек-лист" }).click();
  await page.getByRole("button", { name: "Добавить", exact: true }).click();
  const input = dialog.getByPlaceholder("Добавьте элемент");
  for (const text of ["Пункт 1", "Пункт 2"]) {
    // После Enter поле остаётся открытым для следующего пункта, как в Trello.
    if (!(await input.isVisible())) await dialog.getByRole("button", { name: "Добавить элемент" }).click();
    await input.fill(text);
    await input.press("Enter");
    await expect(dialog.getByRole("checkbox", { name: text })).toBeVisible();
  }
  await dialog.getByRole("checkbox", { name: "Пункт 1" }).click();
  await expect(dialog.getByText("50%")).toBeVisible();
  await expect(dialog.getByText("пункт «Пункт 1» выполнен")).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(cardIn(page, "todo", task.summary)).toContainText("1/2");
  await economist.dispose();
});

scenario("перенос в чужой отдел: получатель без исполнителя, у отправителя — пометка", async (browser) => {
  const odApi = await Api.as("od");
  const support = await Api.as("support");
  const chiefApi = await Api.as("chief");
  const ops = await odApi.departmentId(OPS);
  const fin = await chiefApi.departmentId(FIN);
  const task = await odApi.createTask({ department_id: ops, assignee_id: support.userId });

  // Глава операционной дирекции отправляет задачу финансовой.
  const od = await openAs(browser, "od");
  await od.page.goto(`/tasks/board/department/${ops}?card=${task.id}`);
  await cardDialog(od.page).getByRole("button", { name: "Отправить в отдел" }).click();
  const transfer = od.page.getByRole("dialog", { name: "Отправить в отдел" });
  await transfer.getByPlaceholder("Найти отдел").fill("финансам");
  await transfer.getByRole("option", { name: new RegExp(FIN) }).click();
  await transfer.getByRole("button", { name: "Отправить", exact: true }).click();
  await expect(transfer).toBeHidden();
  await openBoard(od.page, `/tasks/board/department/${ops}`);
  await expect(od.page.getByTestId(`board-card-${task.id}`)).toContainText(`Отправлено в «${FIN}»`);

  // Финансовая дирекция видит её у себя — без исполнителя.
  const chief = await openAs(browser, "chief");
  await openBoard(chief.page, `/tasks/board/department/${fin}`);
  await expect(cardIn(chief.page, "todo", task.summary)).toBeVisible();
  // Ответ API — сырые поля (`assignee_id`), без нормализации фронта.
  const moved = await chiefApi.get(`/api/tasks/v1/tasks/${task.id}/`);
  expect(moved.assignee_id).toBeNull();
  expect(moved.assignees ?? []).toHaveLength(0);
  for (const api of [odApi, support, chiefApi]) await api.dispose();
});

scenario("ОД на доске чужого отдела: без правки, комментарий публикуется", async (browser) => {
  const chiefApi = await Api.as("chief");
  const fin = await chiefApi.departmentId(FIN);
  const task = await chiefApi.createTask({ department_id: fin });

  const od = await openAs(browser, "od");
  await openBoard(od.page, `/tasks/board/department/${fin}`);
  await cardIn(od.page, "todo", task.summary).click();
  const dialog = cardDialog(od.page);
  await expect(dialog.getByText(task.summary).first()).toBeVisible();
  for (const name of ["Участники", "Метки", "Чек-лист", "Даты", "Отправить в отдел"]) {
    await expect(dialog.getByRole("button", { name, exact: true })).toHaveCount(0);
  }
  const comment = `Комментарий ОД ${uniq()}`;
  await dialog.getByPlaceholder("Напишите комментарий…").fill(comment);
  await dialog.getByRole("button", { name: "Сохранить" }).click();
  await expect(dialog.getByText(comment)).toBeVisible();
  await chiefApi.dispose();
});

scenario("запрос «на исполнение»: исполнитель заменяет, история отдела", async (browser) => {
  const hrApi = await Api.as("hr");
  const supportApi = await Api.as("support");
  const ops = await hrApi.departmentId(OPS);
  const task = await hrApi.createTask({ department_id: ops, assignee_id: supportApi.userId });

  // Коллега из того же отдела просит задачу себе.
  const buyer = await openAs(browser, "buyer");
  await openBoard(buyer.page, `/tasks/board/department/${ops}`);
  await cardIn(buyer.page, "todo", task.summary).click();
  await requestAccess(buyer.page, "на исполнение");

  // Исполнитель решает из панели «Запросы».
  const support = await openAs(browser, "support");
  await support.page.goto("/tasks/board?panel=requests");
  const row = support.page.getByRole("listitem").filter({ hasText: task.summary });
  await row.getByRole("button", { name: "Сделать исполнителем" }).click();
  await expect(row).toBeHidden();

  // У автора (тоже решающего) запрос ушёл из «Ждут решения».
  const inbox = await hrApi.get("/api/tasks/v1/access-requests/inbox");
  expect(inbox.to_decide.filter((item: { task: { id: number } }) => item.task.id === task.id)).toHaveLength(0);

  // Задача ушла к коллеге: на его личной доске есть, у прежнего исполнителя — нет.
  await openBoard(buyer.page, "/tasks/board");
  await expect(buyer.page.getByTestId(`board-card-${task.id}`)).toBeVisible();
  await openBoard(support.page, "/tasks/board");
  await expect(support.page.getByTestId(`board-card-${task.id}`)).toHaveCount(0);

  // Глава отдела видит запись в «Истории отдела».
  const od = await openAs(browser, "od");
  await od.page.goto(`/tasks/board/department/${ops}?panel=requests`);
  await od.page.getByRole("tab", { name: "История отдела" }).click();
  await expect(od.page.getByRole("listitem").filter({ hasText: task.summary })).toContainText("одобрен");
  for (const api of [hrApi, supportApi]) await api.dispose();
});

scenario("запрос «на владение»: автор не решает, руководитель делает делегатом", async (browser) => {
  const hrApi = await Api.as("hr");
  const odApi = await Api.as("od");
  const supportApi = await Api.as("support");
  const ops = await hrApi.departmentId(OPS);
  const task = await hrApi.createTask({ department_id: ops, assignee_id: supportApi.userId,
    supervisor_id: odApi.userId });

  const buyer = await openAs(browser, "buyer");
  await buyer.page.goto(`/tasks/board/department/${ops}?card=${task.id}`);
  await requestAccess(buyer.page, "на владение");

  // Автор задачи — не решающий запроса на владение.
  const author = await openAs(browser, "hr");
  await author.page.goto(`/tasks/board/department/${ops}?card=${task.id}`);
  await expect(cardDialog(author.page).getByText(task.summary).first()).toBeVisible();
  await expect(cardDialog(author.page).getByRole("button", { name: "Сделать делегатом" })).toHaveCount(0);

  const od = await openAs(browser, "od");
  await od.page.goto("/tasks/board?panel=requests");
  const row = od.page.getByRole("listitem").filter({ hasText: task.summary });
  await row.getByRole("button", { name: "Сделать делегатом" }).click();
  await expect(row).toBeHidden();

  // Делегат правит задачу целиком, руководитель прежний.
  const detail = await odApi.get(`/api/tasks/v1/tasks/${task.id}/`);
  expect(detail.supervisor_id).toBe(odApi.userId);
  await buyer.page.goto(`/tasks/board?card=${task.id}`);
  await expect(cardDialog(buyer.page).getByRole("button", { name: "Чек-лист" })).toBeVisible();
  for (const api of [hrApi, odApi, supportApi]) await api.dispose();
});

scenario("профиль: новая задача, переход на доску, после просмотра — не новая", async (browser) => {
  const chiefApi = await Api.as("chief");
  const economistApi = await Api.as("economist");
  const fin = await chiefApi.departmentId(FIN);
  const task = await chiefApi.createTask({ department_id: fin, assignee_id: economistApi.userId });

  const { page } = await openAs(browser, "economist");
  let widget = await openProfileTasks(page);
  await widget.getByRole("link", { name: new RegExp(`Новая: ${task.summary}`) }).click();
  await expect(page).toHaveURL(new RegExp(`/tasks/board\\?card=${task.id}`));
  await expect(cardDialog(page).getByText(task.summary).first()).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(cardDialog(page)).toBeHidden();
  await expect(page).toHaveURL(/\/tasks\/board$/);

  // Переключатель досок — на доску своего отдела.
  await page.getByRole("button", { name: "Другие доски" }).click();
  await page.getByRole("option", { name: new RegExp(FIN) }).click();
  await expect(page).toHaveURL(new RegExp(`/tasks/board/department/${fin}`));

  widget = await openProfileTasks(page);
  await expect(widget.getByRole("link", { name: new RegExp(`Новая: ${task.summary}`) })).toHaveCount(0);
  for (const api of [chiefApi, economistApi]) await api.dispose();
});
