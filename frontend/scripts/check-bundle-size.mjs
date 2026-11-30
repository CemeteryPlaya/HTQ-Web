// scripts/check-bundle-size.mjs
// Performance budget enforcement — fails CI/CD if limits exceeded
import { readdirSync, statSync } from 'fs';
import { join } from 'path';

const BUDGET = {
    // 10 MB — total dist/assets. История: 10 MB → 10.6 MB (30.11.2026):
    // предпросмотр файлов (волна 2 доработок по ревью, R2.4) — ленивые чанки
    // xlsx (SheetJS 0.20.3, 483 KB + .br 128 KB) и docx-preview (168 KB +
    // .br 42 KB), в первую загрузку не попадают; итог 10417 KB, запас ~4%.
    // Жёсткий потолок волны — 11.5 MB (спека §2.4 п.7).
    totalAssets: 10.6 * 1024 * 1024,
    singleChunk: 1024 * 1024,       // 1 MB — any single JS chunk (parsed)
    // 6.75 MB — total JS. История: 5 MB → 5.5 MB при мердже ruslan ->
    // pre-production (две фич-линии дали 5173 KB, 1% сверх потолка).
    // 5.5 MB → 6.25 MB (29.09.2026): модуль БЗО «Закупки и оплаты» —
    // экраны бюджета, заявки, плана, договора, счёта, подотчёта (B) и
    // справочников, проектов, контрагентов (A). Ветка new-module-BPP-merge
    // уже дала 5701 KB, этап 3 B — +227 KB, этап 3 A — +79 KB, вместе
    // ~6007 KB. Всё это ленивые чанки раздела /bpp (крупнейший — форма
    // счёта, 28 KB), в первую загрузку не попадают; превышения по чанкам и
    // дублей нет — рост честный. Запас ~6% — на этапы 4–5 (выписки, дашборд,
    // альтернативы); ужмётся, когда A6.2 снимет старые экраны pages/contracts.
    // 6.25 MB → 6.75 MB (23.10.2026): мердж sanzhar в ruslan — модуль
    // «Тендер» (карточка тендера 85 KB, портал поставщика 49 KB) и канбан-
    // доски задач (BoardsPage 61 KB, dnd 92 KB): ruslan до мерджа — 6280 KB,
    // sanzhar — 6520 KB, вместе с досками K1.x — 6595 KB. Тоже ленивые чанки.
    // Крупнейший кандидат на ужатие — AdminNews (689 KB), рос не он.
    // 6.75 MB → 7.25 MB (22.11.2026): кадры — личное дело (вкладка карточки
    // сотрудника: HREmployeeCard 13 → 148 KB), кадровые документы и журнал
    // регистрации (HrDocsPage 41 KB, RegistrationJournalPage 11 KB),
    // «Начисления» (PayrollPage 23 KB), реестры «Личные дела» и «ЕСУТД»,
    // рекрутинг от задачи (RecruitmentPage и VacancyPage по 14 KB). Всё —
    // ленивые чанки /hr и /payroll, в первую загрузку не попадают; итог
    // 7108 KB, запас ~4%. Карточку сотрудника можно ужать, вынеся вкладку
    // «Личное дело» в свой чанк, — итог по JS от этого не уменьшится.
    // 7.25 MB → 8 MB (30.11.2026): предпросмотр файлов (волна 2 доработок
    // по ревью, R2.4) — ленивые чанки xlsx (SheetJS 0.20.3, 483 KB) и
    // docx-preview (168 KB, с jszip внутри) плюс FilePreview (27 KB); грузятся
    // только при открытии таблицы или DOCX, первая загрузка не выросла.
    // Итог 7830 KB, запас ~4%. Жёсткий потолок волны — 8.25 MB (спека §2.4 п.7).
    totalJS: 8 * 1024 * 1024,
};

function getFileSizes(dir) {
    const results = { js: 0, css: 0, total: 0, files: [] };
    for (const file of readdirSync(dir)) {
        const p = join(dir, file);
        const stat = statSync(p);
        if (!stat.isFile()) continue;
        results.total += stat.size;
        if (file.endsWith('.js')) {
            results.js += stat.size;
            results.files.push({ name: file, size: stat.size });
            if (stat.size > BUDGET.singleChunk) {
                console.error(`  ❌ CHUNK TOO LARGE: ${file} = ${(stat.size / 1024).toFixed(0)} KB (limit: ${BUDGET.singleChunk / 1024} KB)`);
                process.exitCode = 1;
            }
        }
        if (file.endsWith('.css')) {
            results.css += stat.size;
        }
    }
    return results;
}

const assetsDir = join(process.cwd(), 'dist', 'assets');
const r = getFileSizes(assetsDir);

console.log('\n📊 Bundle Size Report:');
console.log(`  JS total:     ${(r.js / 1024).toFixed(0)} KB (budget: ${(BUDGET.totalJS / 1024).toFixed(0)} KB)`);
console.log(`  CSS total:    ${(r.css / 1024).toFixed(0)} KB`);
console.log(`  Assets total: ${(r.total / 1024).toFixed(0)} KB (budget: ${(BUDGET.totalAssets / 1024).toFixed(0)} KB)`);
console.log('\n  JS Chunks:');
r.files.sort((a, b) => b.size - a.size).forEach(f => {
    const kb = (f.size / 1024).toFixed(0);
    const flag = f.size > BUDGET.singleChunk ? ' ⚠️' : ' ✅';
    console.log(`    ${flag} ${f.name}: ${kb} KB`);
});

if (r.js > BUDGET.totalJS) {
    console.error(`\n  ❌ TOTAL JS BUDGET EXCEEDED: ${(r.js / 1024).toFixed(0)} KB > ${(BUDGET.totalJS / 1024).toFixed(0)} KB`);
    process.exitCode = 1;
}
if (r.total > BUDGET.totalAssets) {
    console.error(`\n  ❌ TOTAL ASSETS BUDGET EXCEEDED: ${(r.total / 1024).toFixed(0)} KB > ${(BUDGET.totalAssets / 1024).toFixed(0)} KB`);
    process.exitCode = 1;
}

if (!process.exitCode) {
    console.log('\n  ✅ All performance budgets passed!\n');
}
