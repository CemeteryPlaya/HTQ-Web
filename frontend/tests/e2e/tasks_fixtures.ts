/* eslint-disable @typescript-eslint/no-explicit-any -- ответы API здесь не типизированы */
/**
 * Помощники e2e канбан-досок задач (этап S6, решение F-03).
 *
 * Сценарии идут против тестового стека `docker-compose.test-local.yml` и
 * пилотной компании холдинга, подготовленной `scripts/bpp-e2e-seed.sh`
 * (оргструктура `seed_hr_demo`, учётки с паролем `demo12345`):
 *
 *   ./scripts/bpp-e2e-seed.sh
 *   cd frontend && npx playwright test tests/e2e/42_tasks_boards.spec.ts --project=chromium
 *
 * Люди — из двух дирекций холдинга: финансовой и операционной (глава — ОД;
 * у его роли `bpp-od` есть «Доски всех отделов»). Главу финансовой дирекции
 * (ФД) сценарии не берут: на стенде с давней базой его учётка могла быть
 * заведена раньше сида и с другим паролем — сид пароли не переписывает. Задачи
 * сценарии заводят сами через API с уникальными названиями, поэтому повтор
 * и порядок запуска ничего не ломают.
 */
import {
  expect as baseExpect,
  request as pwRequest,
  test,
  type APIRequestContext,
  type Browser,
  type BrowserContext,
  type Locator,
  type Page,
} from "@playwright/test";
import { writeFile } from "node:fs/promises";

import { BPP_API, BPP_BASE, HOST_LABEL, PASSWORD, uniq } from "./bpp_fixtures";

export { uniq } from "./bpp_fixtures";

/** Окно карточки и панель запросов в новом контексте браузера грузят модули
 * dev-сервера заново — ожидание дольше общего (8 с). */
export const expect = baseExpect.configure({ timeout: 20_000 });

/** Почта — `email_for` из `apps/hr/management/group_structures.py`. */
export const PEOPLE = {
  /** Главный бухгалтер, финансовая дирекция. */
  chief: "kim.s@htq.kz",
  /** Экономист-аналитик, финансовая дирекция. */
  economist: "seytkali.a@htq.kz",
  /** Операционный директор — глава операционной дирекции, «Доски всех отделов». */
  od: "kim.v@htq.kz",
  /** Менеджер по кадрам, операционная дирекция. */
  hr: "suleymenova.d@htq.kz",
  /** Менеджер по закупкам, операционная дирекция. */
  buyer: "dyusenov.m@htq.kz",
  /** Специалист технической поддержки, операционная дирекция. */
  support: "abishev.n@htq.kz",
} as const;
export type Who = keyof typeof PEOPLE;

export const FIN = "Дирекция по финансам и экономике";
export const OPS = "Дирекция по операционной деятельности";

export interface Session {
  context: BrowserContext;
  page: Page;
  who: Who;
}

const opened: Session[] = [];

/** Сценарий: при падении — скриншот и текст каждой открытой страницы. */
export function scenario(title: string, body: (browser: Browser) => Promise<void>) {
  test(title, async ({ browser }, testInfo) => {
    test.setTimeout(240_000);
    try {
      await body(browser);
    } catch (error) {
      for (const s of opened) {
        try {
          const file = testInfo.outputPath(`screenshot-${s.who}.png`);
          await s.page.screenshot({ path: file, fullPage: true });
          await testInfo.attach(`screenshot-${s.who}`, { path: file, contentType: "image/png" });
          await writeFile(testInfo.outputPath(`text-${s.who}.txt`), await s.page.locator("body").innerText());
          console.log(`[${s.who}] страница при падении: ${s.page.url()} → ${file}`);
        } catch (e) {
          console.log("скриншот не снят:", String(e));
        }
      }
      throw error;
    } finally {
      for (const s of opened.splice(0)) await s.context.close().catch(() => undefined);
    }
  });
}

/** Свой контекст браузера и вход через экран входа. */
export async function openAs(browser: Browser, who: Who): Promise<Session> {
  const context = await browser.newContext({
    baseURL: BPP_BASE,
    viewport: { width: 1440, height: 900 },
  });
  await context.addInitScript(() => {
    window.localStorage.setItem("i18nextLng", "ru");
  });
  context.setDefaultTimeout(20_000);
  const page = await context.newPage();
  opened.push({ context, page, who });
  await page.goto("/login");
  const password = page.locator('input[type="password"]').first();
  await expect(password).toBeVisible({ timeout: 30_000 });
  await page.locator('input[type="text"]').first().fill(PEOPLE[who]);
  await password.fill(PASSWORD);
  await page.locator('button[type="submit"]').first().click();
  await page.waitForURL((url) => !url.pathname.includes("/login"), { timeout: 30_000 });
  return { context, page, who };
}

/** Клиент бэкенда за человека: подготовка задач и проверки состояния. */
export class Api {
  private constructor(
    private readonly ctx: APIRequestContext,
    readonly who: Who,
    readonly userId: number,
  ) {}

  static async as(who: Who): Promise<Api> {
    const anon = await pwRequest.newContext({
      baseURL: BPP_API,
      extraHTTPHeaders: { "X-HTQ-Company": HOST_LABEL },
    });
    const resp = await anon.post("/api/users/v1/token/", {
      data: { email: PEOPLE[who], password: PASSWORD },
    });
    if (!resp.ok()) throw new Error(`вход ${who} не удался: ${resp.status()} ${await resp.text()}`);
    const { access } = await resp.json();
    await anon.dispose();
    const ctx = await pwRequest.newContext({
      baseURL: BPP_API,
      extraHTTPHeaders: { "X-HTQ-Company": HOST_LABEL, Authorization: `Bearer ${access}` },
    });
    const payload = JSON.parse(Buffer.from(String(access).split(".")[1], "base64url").toString("utf-8"));
    return new Api(ctx, who, Number(payload.user_id));
  }

  async get<T = any>(path: string): Promise<T> {
    const resp = await this.ctx.get(path);
    expect(resp.ok(), `GET ${path}: ${resp.status()} ${await resp.text()}`).toBeTruthy();
    return resp.json();
  }

  async post<T = any>(path: string, data?: unknown): Promise<T> {
    const resp = await this.ctx.post(path, { data: data ?? {} });
    expect(resp.ok(), `POST ${path}: ${resp.status()} ${await resp.text()}`).toBeTruthy();
    return (await resp.json().catch(() => ({}))) as T;
  }

  /** Отдел по названию — из списка досок (у ОД — все отделы компании). */
  async departmentId(name: string): Promise<number> {
    const boards = await this.get("/api/tasks/v1/boards");
    const found = boards.departments.find((item: any) => item.name === name);
    expect(found, `отдел «${name}» среди досок ${this.who}`).toBeTruthy();
    return found.id;
  }

  /** Задача с уникальным названием; ответ — `{id, key, summary, …}`. */
  async createTask(body: {
    summary?: string;
    department_id: number;
    assignee_id?: number | null;
    supervisor_id?: number | null;
    status?: string;
  }): Promise<{ id: number; key: string; summary: string }> {
    return this.post("/api/tasks/v1/tasks/", {
      summary: body.summary ?? `E2E доски ${uniq()}`,
      task_type: "task",
      ...body,
    });
  }

  /** Перенос по личной доске: новая задача начинается только с «Бэклога» или
   * «К выполнению», дальше статус меняет перенос. */
  async move(taskId: number, status: string): Promise<void> {
    await this.post(`/api/tasks/v1/tasks/${taskId}/move`, { board: { kind: "personal" }, status });
  }

  async dispose() {
    await this.ctx.dispose();
  }
}

/** Колонка доски по статусу и карточка в ней по названию. */
export function column(page: Page, status: string): Locator {
  return page.getByTestId(`board-column-${status}`);
}

/** Открыть доску и дождаться колонок: первый заход на dev-сервер Vite
 * собирает модули дольше обычного ожидания `expect`. */
export async function openBoard(page: Page, url: string): Promise<void> {
  await page.goto(url);
  await expect(column(page, "todo")).toBeVisible({ timeout: 60_000 });
}

/** Профиль и загруженный блок «Мои задачи»: страница тяжёлая (календарь,
 * карточка сотрудника), сводка приходит не сразу. */
export async function openProfileTasks(page: Page): Promise<Locator> {
  await page.goto("/myprofile");
  const widget = page.getByRole("region", { name: "Мои задачи" });
  await expect(widget.getByText(/^(Новые|Ближайшие|Ближайших задач нет|Задач нет)/).first())
    .toBeVisible({ timeout: 60_000 });
  return widget;
}

/** Сама карточка (у обёртки перетаскивания та же роль и то же имя). */
export function cardIn(page: Page, status: string, summary: string): Locator {
  return column(page, status).getByTestId(/^board-card-/).filter({ hasText: summary });
}

/** Ручка перетаскивания @hello-pangea/dnd вокруг карточки. */
export function dragHandle(page: Page, status: string, summary: string): Locator {
  return column(page, status).locator("[data-rfd-drag-handle-draggable-id]").filter({ hasText: summary });
}

/** Окно карточки по `?card=`. */
export function cardDialog(page: Page): Locator {
  return page.getByRole("dialog");
}
