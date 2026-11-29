/**
 * Спокойный вид окон (аудит 29.11.2026, st-08, mb-07, mb-08; вариант `calm:`,
 * src/lib/ux/uiStyle.ts). Общий для Dialog и AlertDialog.
 *
 * Затемнение — лёгкое, с размытием: окно не отрезает страницу, из которой его
 * открыли. На компьютере окно — с крупным скруглением и глубокой тенью. На
 * телефоне (до `sm`) — нижний лист: прижато к низу, ручка сверху, выезжает
 * снизу и туда же уходит, кнопки футера во всю ширину под большим пальцем.
 */
export const calmOverlayClass = "calm:bg-[hsl(220_25%_10%/0.32)] calm:backdrop-blur-[2px]";

export const calmContentClass = [
  "calm:border-transparent calm:shadow-[0_24px_60px_-12px_hsl(220_30%_10%/0.35)] calm:sm:rounded-[18px]",
  // Нижний лист на телефоне.
  "calm:max-sm:inset-x-0 calm:max-sm:bottom-0 calm:max-sm:top-auto calm:max-sm:left-0 calm:max-sm:translate-x-0 calm:max-sm:translate-y-0",
  "calm:max-sm:w-full calm:max-sm:max-w-none calm:max-sm:max-h-[92dvh] calm:max-sm:rounded-none calm:max-sm:rounded-t-[20px]",
  "calm:max-sm:pt-7 calm:max-sm:pb-[max(1rem,env(safe-area-inset-bottom))]",
  "calm:max-sm:duration-300 calm:max-sm:ease-[cubic-bezier(0.32,0.72,0,1)]",
  "calm:max-sm:data-[state=open]:slide-in-from-left-0 calm:max-sm:data-[state=open]:slide-in-from-bottom-full calm:max-sm:data-[state=open]:zoom-in-100",
  "calm:max-sm:data-[state=closed]:slide-out-to-left-0 calm:max-sm:data-[state=closed]:slide-out-to-bottom-full calm:max-sm:data-[state=closed]:zoom-out-100",
  // Ручка листа.
  "calm:max-sm:before:absolute calm:max-sm:before:left-1/2 calm:max-sm:before:top-2 calm:max-sm:before:h-[5px] calm:max-sm:before:w-9 calm:max-sm:before:-translate-x-1/2 calm:max-sm:before:rounded-full calm:max-sm:before:bg-muted-foreground/30",
].join(" ");

/** Кнопки футера на телефоне — во всю ширину и выше. */
export const calmFooterClass = "calm:max-sm:gap-2 calm:max-sm:[&>*]:min-h-12 calm:max-sm:[&>*]:w-full";
