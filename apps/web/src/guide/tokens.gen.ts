// scripts/design.mjs가 apps/web/src/styles/theme.css에서 만들어 낸 파일이다. 직접 고치지 않는다.
export type Token = { kind: string; group: string; name: string; value: string; light: string; dark: string; sample?: string };
export type Pair = { text: string; on: string; min: number; textClass: string; onClass: string; light: number; dark: number };

export const TOKENS: Token[] = [
  {
    "kind": "color",
    "group": "색: 바탕",
    "name": "bg",
    "value": "light-dark(#f6f7f9, #151518)",
    "light": "#f6f7f9",
    "dark": "#151518",
    "sample": "bg-bg"
  },
  {
    "kind": "color",
    "group": "색: 바탕",
    "name": "surface",
    "value": "light-dark(#ffffff, #1d1d21)",
    "light": "#ffffff",
    "dark": "#1d1d21",
    "sample": "bg-surface"
  },
  {
    "kind": "color",
    "group": "색: 바탕",
    "name": "sunken",
    "value": "light-dark(#eceef2, #0e0e10)",
    "light": "#eceef2",
    "dark": "#0e0e10",
    "sample": "bg-sunken"
  },
  {
    "kind": "color",
    "group": "색: 바탕",
    "name": "inverse",
    "value": "light-dark(#18181b, #f2f2f4)",
    "light": "#18181b",
    "dark": "#f2f2f4",
    "sample": "bg-inverse"
  },
  {
    "kind": "color",
    "group": "색: 선",
    "name": "line",
    "value": "light-dark(rgb(24 24 27 / 0.09), rgb(255 255 255 / 0.1))",
    "light": "rgb(24 24 27 / 0.09)",
    "dark": "rgb(255 255 255 / 0.1)",
    "sample": "bg-line"
  },
  {
    "kind": "color",
    "group": "색: 선",
    "name": "line-strong",
    "value": "light-dark(rgb(24 24 27 / 0.18), rgb(255 255 255 / 0.2))",
    "light": "rgb(24 24 27 / 0.18)",
    "dark": "rgb(255 255 255 / 0.2)",
    "sample": "bg-line-strong"
  },
  {
    "kind": "color",
    "group": "색: 글자와 표식",
    "name": "text",
    "value": "light-dark(#18181b, #f2f2f4)",
    "light": "#18181b",
    "dark": "#f2f2f4",
    "sample": "bg-text"
  },
  {
    "kind": "color",
    "group": "색: 글자와 표식",
    "name": "text-2",
    "value": "light-dark(#4b4b55, #b9b9c2)",
    "light": "#4b4b55",
    "dark": "#b9b9c2",
    "sample": "bg-text-2"
  },
  {
    "kind": "color",
    "group": "색: 글자와 표식",
    "name": "text-3",
    "value": "light-dark(#696974, #9494a0)",
    "light": "#696974",
    "dark": "#9494a0",
    "sample": "bg-text-3"
  },
  {
    "kind": "color",
    "group": "색: 글자와 표식",
    "name": "on-inverse",
    "value": "light-dark(#ffffff, #18181b)",
    "light": "#ffffff",
    "dark": "#18181b",
    "sample": "bg-on-inverse"
  },
  {
    "kind": "color",
    "group": "색: 글자와 표식",
    "name": "mark",
    "value": "light-dark(#85858f, #6e6e7a)",
    "light": "#85858f",
    "dark": "#6e6e7a",
    "sample": "bg-mark"
  },
  {
    "kind": "color",
    "group": "색: 사람 차례",
    "name": "turn",
    "value": "light-dark(#c2410c, #ff9354)",
    "light": "#c2410c",
    "dark": "#ff9354",
    "sample": "bg-turn"
  },
  {
    "kind": "color",
    "group": "색: 사람 차례",
    "name": "turn-bg",
    "value": "light-dark(#fff3ea, #2e1c12)",
    "light": "#fff3ea",
    "dark": "#2e1c12",
    "sample": "bg-turn-bg"
  },
  {
    "kind": "color",
    "group": "색: 사람 차례",
    "name": "turn-inverse",
    "value": "light-dark(#ff9354, #c2410c)",
    "light": "#ff9354",
    "dark": "#c2410c",
    "sample": "bg-turn-inverse"
  },
  {
    "kind": "color",
    "group": "색: 정상과 멈춤",
    "name": "ok",
    "value": "light-dark(#15803d, #4cc27a)",
    "light": "#15803d",
    "dark": "#4cc27a",
    "sample": "bg-ok"
  },
  {
    "kind": "color",
    "group": "색: 정상과 멈춤",
    "name": "ok-bg",
    "value": "light-dark(#ecf6ef, #12261a)",
    "light": "#ecf6ef",
    "dark": "#12261a",
    "sample": "bg-ok-bg"
  },
  {
    "kind": "color",
    "group": "색: 정상과 멈춤",
    "name": "stop",
    "value": "light-dark(#b91c1c, #f87171)",
    "light": "#b91c1c",
    "dark": "#f87171",
    "sample": "bg-stop"
  },
  {
    "kind": "color",
    "group": "색: 정상과 멈춤",
    "name": "stop-bg",
    "value": "light-dark(#fcefee, #2d1616)",
    "light": "#fcefee",
    "dark": "#2d1616",
    "sample": "bg-stop-bg"
  },
  {
    "kind": "color",
    "group": "색: 강조",
    "name": "accent",
    "value": "light-dark(#2563eb, #7aa5ff)",
    "light": "#2563eb",
    "dark": "#7aa5ff",
    "sample": "bg-accent"
  },
  {
    "kind": "spacing",
    "group": "여백",
    "name": "0",
    "value": "0px",
    "light": "0px",
    "dark": "0px",
    "sample": "w-0"
  },
  {
    "kind": "spacing",
    "group": "여백",
    "name": "px",
    "value": "1px",
    "light": "1px",
    "dark": "1px",
    "sample": "w-px"
  },
  {
    "kind": "spacing",
    "group": "여백",
    "name": "0.5",
    "value": "2px",
    "light": "2px",
    "dark": "2px",
    "sample": "w-0.5"
  },
  {
    "kind": "spacing",
    "group": "여백",
    "name": "1",
    "value": "4px",
    "light": "4px",
    "dark": "4px",
    "sample": "w-1"
  },
  {
    "kind": "spacing",
    "group": "여백",
    "name": "1.5",
    "value": "6px",
    "light": "6px",
    "dark": "6px",
    "sample": "w-1.5"
  },
  {
    "kind": "spacing",
    "group": "여백",
    "name": "2",
    "value": "8px",
    "light": "8px",
    "dark": "8px",
    "sample": "w-2"
  },
  {
    "kind": "spacing",
    "group": "여백",
    "name": "3",
    "value": "12px",
    "light": "12px",
    "dark": "12px",
    "sample": "w-3"
  },
  {
    "kind": "spacing",
    "group": "여백",
    "name": "4",
    "value": "16px",
    "light": "16px",
    "dark": "16px",
    "sample": "w-4"
  },
  {
    "kind": "spacing",
    "group": "여백",
    "name": "5",
    "value": "20px",
    "light": "20px",
    "dark": "20px",
    "sample": "w-5"
  },
  {
    "kind": "spacing",
    "group": "여백",
    "name": "6",
    "value": "24px",
    "light": "24px",
    "dark": "24px",
    "sample": "w-6"
  },
  {
    "kind": "spacing",
    "group": "여백",
    "name": "8",
    "value": "32px",
    "light": "32px",
    "dark": "32px",
    "sample": "w-8"
  },
  {
    "kind": "spacing",
    "group": "여백",
    "name": "10",
    "value": "40px",
    "light": "40px",
    "dark": "40px",
    "sample": "w-10"
  },
  {
    "kind": "spacing",
    "group": "여백",
    "name": "12",
    "value": "48px",
    "light": "48px",
    "dark": "48px",
    "sample": "w-12"
  },
  {
    "kind": "spacing",
    "group": "여백",
    "name": "16",
    "value": "64px",
    "light": "64px",
    "dark": "64px",
    "sample": "w-16"
  },
  {
    "kind": "spacing",
    "group": "누르는 요소의 높이",
    "name": "ctl-xs",
    "value": "24px",
    "light": "24px",
    "dark": "24px",
    "sample": "w-ctl-xs"
  },
  {
    "kind": "spacing",
    "group": "누르는 요소의 높이",
    "name": "ctl-sm",
    "value": "28px",
    "light": "28px",
    "dark": "28px",
    "sample": "w-ctl-sm"
  },
  {
    "kind": "spacing",
    "group": "누르는 요소의 높이",
    "name": "ctl-md",
    "value": "32px",
    "light": "32px",
    "dark": "32px",
    "sample": "w-ctl-md"
  },
  {
    "kind": "spacing",
    "group": "누르는 요소의 높이",
    "name": "ctl-lg",
    "value": "36px",
    "light": "36px",
    "dark": "36px",
    "sample": "w-ctl-lg"
  },
  {
    "kind": "spacing",
    "group": "누르는 요소의 높이",
    "name": "touch",
    "value": "44px",
    "light": "44px",
    "dark": "44px",
    "sample": "w-touch"
  },
  {
    "kind": "spacing",
    "group": "앱 틀의 크기: 위쪽 줄의 높이, 왼쪽 메뉴의 폭(넓은 화면과 아이콘만 보이는 화면)",
    "name": "topbar",
    "value": "52px",
    "light": "52px",
    "dark": "52px",
    "sample": "w-topbar"
  },
  {
    "kind": "spacing",
    "group": "앱 틀의 크기: 위쪽 줄의 높이, 왼쪽 메뉴의 폭(넓은 화면과 아이콘만 보이는 화면)",
    "name": "side",
    "value": "224px",
    "light": "224px",
    "dark": "224px",
    "sample": "w-side"
  },
  {
    "kind": "spacing",
    "group": "앱 틀의 크기: 위쪽 줄의 높이, 왼쪽 메뉴의 폭(넓은 화면과 아이콘만 보이는 화면)",
    "name": "rail",
    "value": "56px",
    "light": "56px",
    "dark": "56px",
    "sample": "w-rail"
  },
  {
    "kind": "spacing",
    "group": "업무 상세에서 오른쪽에 두는 세부 정보 칸의 폭",
    "name": "aside",
    "value": "320px",
    "light": "320px",
    "dark": "320px",
    "sample": "w-aside"
  },
  {
    "kind": "spacing",
    "group": "칸반의 크기: 열의 가장 좁은 폭, 화면 높이에서 위쪽 줄과 제목과 필터를 뺀 열의 가장 큰 높이",
    "name": "col",
    "value": "208px",
    "light": "208px",
    "dark": "208px",
    "sample": "w-col"
  },
  {
    "kind": "spacing",
    "group": "칸반의 크기: 열의 가장 좁은 폭, 화면 높이에서 위쪽 줄과 제목과 필터를 뺀 열의 가장 큰 높이",
    "name": "board",
    "value": "calc(100dvh - 240px)",
    "light": "calc(100dvh - 240px)",
    "dark": "calc(100dvh - 240px)",
    "sample": "w-board"
  },
  {
    "kind": "spacing",
    "group": "달력의 크기: 넓은 화면에서 날짜 칸의 가장 낮은 높이",
    "name": "day",
    "value": "104px",
    "light": "104px",
    "dark": "104px",
    "sample": "w-day"
  },
  {
    "kind": "spacing",
    "group": "하나 고르기 입력의 가장 좁은 폭",
    "name": "pick",
    "value": "112px",
    "light": "112px",
    "dark": "112px",
    "sample": "w-pick"
  },
  {
    "kind": "spacing",
    "group": "그림을 크게 보는 창의 가장 큰 높이",
    "name": "tall",
    "value": "94dvh",
    "light": "94dvh",
    "dark": "94dvh",
    "sample": "w-tall"
  },
  {
    "kind": "font",
    "group": "글자",
    "name": "sans",
    "value": "\"IBM Plex Sans KR\", \"Pretendard\", \"Apple SD Gothic Neo\", \"Noto Sans KR\", \"Noto Sans CJK KR\", \"Malgun Gothic\", sans-serif",
    "light": "\"IBM Plex Sans KR\", \"Pretendard\", \"Apple SD Gothic Neo\", \"Noto Sans KR\", \"Noto Sans CJK KR\", \"Malgun Gothic\", sans-serif",
    "dark": "\"IBM Plex Sans KR\", \"Pretendard\", \"Apple SD Gothic Neo\", \"Noto Sans KR\", \"Noto Sans CJK KR\", \"Malgun Gothic\", sans-serif",
    "sample": "font-sans"
  },
  {
    "kind": "font",
    "group": "글자",
    "name": "mono",
    "value": "\"IBM Plex Mono\", \"IBM Plex Sans KR\", ui-monospace, \"SFMono-Regular\", Menlo, monospace",
    "light": "\"IBM Plex Mono\", \"IBM Plex Sans KR\", ui-monospace, \"SFMono-Regular\", Menlo, monospace",
    "dark": "\"IBM Plex Mono\", \"IBM Plex Sans KR\", ui-monospace, \"SFMono-Regular\", Menlo, monospace",
    "sample": "font-mono"
  },
  {
    "kind": "text",
    "group": "글자",
    "name": "2xs",
    "value": "11px",
    "light": "11px",
    "dark": "11px",
    "sample": "text-2xs"
  },
  {
    "kind": "text",
    "group": "글자",
    "name": "xs",
    "value": "12px",
    "light": "12px",
    "dark": "12px",
    "sample": "text-xs"
  },
  {
    "kind": "text",
    "group": "글자",
    "name": "sm",
    "value": "13px",
    "light": "13px",
    "dark": "13px",
    "sample": "text-sm"
  },
  {
    "kind": "text",
    "group": "글자",
    "name": "base",
    "value": "14px",
    "light": "14px",
    "dark": "14px",
    "sample": "text-base"
  },
  {
    "kind": "text",
    "group": "글자",
    "name": "md",
    "value": "16px",
    "light": "16px",
    "dark": "16px",
    "sample": "text-md"
  },
  {
    "kind": "text",
    "group": "글자",
    "name": "lg",
    "value": "18px",
    "light": "18px",
    "dark": "18px",
    "sample": "text-lg"
  },
  {
    "kind": "text",
    "group": "글자",
    "name": "xl",
    "value": "20px",
    "light": "20px",
    "dark": "20px",
    "sample": "text-xl"
  },
  {
    "kind": "text",
    "group": "글자",
    "name": "2xl",
    "value": "28px",
    "light": "28px",
    "dark": "28px",
    "sample": "text-2xl"
  },
  {
    "kind": "text",
    "group": "글자",
    "name": "display",
    "value": "40px",
    "light": "40px",
    "dark": "40px",
    "sample": "text-display"
  },
  {
    "kind": "font-weight",
    "group": "글자",
    "name": "normal",
    "value": "400",
    "light": "400",
    "dark": "400",
    "sample": "font-normal"
  },
  {
    "kind": "font-weight",
    "group": "글자",
    "name": "medium",
    "value": "500",
    "light": "500",
    "dark": "500",
    "sample": "font-medium"
  },
  {
    "kind": "font-weight",
    "group": "글자",
    "name": "semibold",
    "value": "600",
    "light": "600",
    "dark": "600",
    "sample": "font-semibold"
  },
  {
    "kind": "leading",
    "group": "글자",
    "name": "tight",
    "value": "1.25",
    "light": "1.25",
    "dark": "1.25",
    "sample": "leading-tight"
  },
  {
    "kind": "leading",
    "group": "글자",
    "name": "snug",
    "value": "1.4",
    "light": "1.4",
    "dark": "1.4",
    "sample": "leading-snug"
  },
  {
    "kind": "leading",
    "group": "글자",
    "name": "normal",
    "value": "1.55",
    "light": "1.55",
    "dark": "1.55",
    "sample": "leading-normal"
  },
  {
    "kind": "radius",
    "group": "모서리",
    "name": "xs",
    "value": "2px",
    "light": "2px",
    "dark": "2px",
    "sample": "rounded-xs"
  },
  {
    "kind": "radius",
    "group": "모서리",
    "name": "sm",
    "value": "4px",
    "light": "4px",
    "dark": "4px",
    "sample": "rounded-sm"
  },
  {
    "kind": "radius",
    "group": "모서리",
    "name": "md",
    "value": "6px",
    "light": "6px",
    "dark": "6px",
    "sample": "rounded-md"
  },
  {
    "kind": "radius",
    "group": "모서리",
    "name": "lg",
    "value": "8px",
    "light": "8px",
    "dark": "8px",
    "sample": "rounded-lg"
  },
  {
    "kind": "radius",
    "group": "모서리",
    "name": "xl",
    "value": "12px",
    "light": "12px",
    "dark": "12px",
    "sample": "rounded-xl"
  },
  {
    "kind": "radius",
    "group": "모서리",
    "name": "full",
    "value": "9999px",
    "light": "9999px",
    "dark": "9999px",
    "sample": "rounded-full"
  },
  {
    "kind": "shadow",
    "group": "그림자: 가는 선, 카드, 올림, 떠 있는 것",
    "name": "line",
    "value": "inset 0 0 0 1px var(--color-line)",
    "light": "inset 0 0 0 1px var(--color-line)",
    "dark": "inset 0 0 0 1px var(--color-line)",
    "sample": "shadow-line"
  },
  {
    "kind": "shadow",
    "group": "그림자: 가는 선, 카드, 올림, 떠 있는 것",
    "name": "line-strong",
    "value": "inset 0 0 0 1px var(--color-line-strong)",
    "light": "inset 0 0 0 1px var(--color-line-strong)",
    "dark": "inset 0 0 0 1px var(--color-line-strong)",
    "sample": "shadow-line-strong"
  },
  {
    "kind": "shadow",
    "group": "그림자: 가는 선, 카드, 올림, 떠 있는 것",
    "name": "card",
    "value": "0 0 0 1px light-dark(rgb(24 24 27 / 0.07), rgb(255 255 255 / 0.08)), 0 1px 2px rgb(24 24 27 / 0.05), 0 3px 8px -3px rgb(24 24 27 / 0.08)",
    "light": "0 0 0 1px light-dark(rgb(24 24 27 / 0.07), rgb(255 255 255 / 0.08)), 0 1px 2px rgb(24 24 27 / 0.05), 0 3px 8px -3px rgb(24 24 27 / 0.08)",
    "dark": "0 0 0 1px light-dark(rgb(24 24 27 / 0.07), rgb(255 255 255 / 0.08)), 0 1px 2px rgb(24 24 27 / 0.05), 0 3px 8px -3px rgb(24 24 27 / 0.08)",
    "sample": "shadow-card"
  },
  {
    "kind": "shadow",
    "group": "그림자: 가는 선, 카드, 올림, 떠 있는 것",
    "name": "up",
    "value": "0 0 0 1px light-dark(rgb(24 24 27 / 0.09), rgb(255 255 255 / 0.12)), 0 2px 4px rgb(24 24 27 / 0.06), 0 10px 20px -6px rgb(24 24 27 / 0.14)",
    "light": "0 0 0 1px light-dark(rgb(24 24 27 / 0.09), rgb(255 255 255 / 0.12)), 0 2px 4px rgb(24 24 27 / 0.06), 0 10px 20px -6px rgb(24 24 27 / 0.14)",
    "dark": "0 0 0 1px light-dark(rgb(24 24 27 / 0.09), rgb(255 255 255 / 0.12)), 0 2px 4px rgb(24 24 27 / 0.06), 0 10px 20px -6px rgb(24 24 27 / 0.14)",
    "sample": "shadow-up"
  },
  {
    "kind": "shadow",
    "group": "그림자: 가는 선, 카드, 올림, 떠 있는 것",
    "name": "float",
    "value": "0 0 0 1px light-dark(rgb(24 24 27 / 0.08), rgb(255 255 255 / 0.12)), 0 4px 8px -2px rgb(24 24 27 / 0.08), 0 20px 40px -8px rgb(24 24 27 / 0.2)",
    "light": "0 0 0 1px light-dark(rgb(24 24 27 / 0.08), rgb(255 255 255 / 0.12)), 0 4px 8px -2px rgb(24 24 27 / 0.08), 0 20px 40px -8px rgb(24 24 27 / 0.2)",
    "dark": "0 0 0 1px light-dark(rgb(24 24 27 / 0.08), rgb(255 255 255 / 0.12)), 0 4px 8px -2px rgb(24 24 27 / 0.08), 0 20px 40px -8px rgb(24 24 27 / 0.2)",
    "sample": "shadow-float"
  },
  {
    "kind": "breakpoint",
    "group": "화면 폭 기준",
    "name": "sm",
    "value": "760px",
    "light": "760px",
    "dark": "760px"
  },
  {
    "kind": "breakpoint",
    "group": "화면 폭 기준",
    "name": "md",
    "value": "900px",
    "light": "900px",
    "dark": "900px"
  },
  {
    "kind": "breakpoint",
    "group": "화면 폭 기준",
    "name": "lg",
    "value": "1180px",
    "light": "1180px",
    "dark": "1180px"
  },
  {
    "kind": "container",
    "group": "글과 창의 폭",
    "name": "search",
    "value": "288px",
    "light": "288px",
    "dark": "288px",
    "sample": "max-w-search"
  },
  {
    "kind": "container",
    "group": "글과 창의 폭",
    "name": "dialog",
    "value": "min(480px, calc(100vw - 32px))",
    "light": "min(480px, calc(100vw - 32px))",
    "dark": "min(480px, calc(100vw - 32px))",
    "sample": "max-w-dialog"
  },
  {
    "kind": "container",
    "group": "글과 창의 폭",
    "name": "viewer",
    "value": "min(1400px, 96vw)",
    "light": "min(1400px, 96vw)",
    "dark": "min(1400px, 96vw)",
    "sample": "max-w-viewer"
  },
  {
    "kind": "container",
    "group": "글과 창의 폭",
    "name": "prose",
    "value": "720px",
    "light": "720px",
    "dark": "720px",
    "sample": "max-w-prose"
  },
  {
    "kind": "container",
    "group": "글과 창의 폭",
    "name": "form",
    "value": "1024px",
    "light": "1024px",
    "dark": "1024px",
    "sample": "max-w-form"
  },
  {
    "kind": "container",
    "group": "글과 창의 폭",
    "name": "page",
    "value": "1440px",
    "light": "1440px",
    "dark": "1440px",
    "sample": "max-w-page"
  },
  {
    "kind": "ease",
    "group": "움직임",
    "name": "out",
    "value": "cubic-bezier(0.22, 1, 0.36, 1)",
    "light": "cubic-bezier(0.22, 1, 0.36, 1)",
    "dark": "cubic-bezier(0.22, 1, 0.36, 1)"
  }
];

export const PAIRS: Pair[] = [
  {
    "text": "text",
    "on": "bg",
    "min": 4.5,
    "textClass": "text-text",
    "onClass": "bg-bg",
    "light": 16.53,
    "dark": 16.3
  },
  {
    "text": "text-2",
    "on": "bg",
    "min": 4.5,
    "textClass": "text-text-2",
    "onClass": "bg-bg",
    "light": 8.04,
    "dark": 9.36
  },
  {
    "text": "text-3",
    "on": "bg",
    "min": 4.5,
    "textClass": "text-text-3",
    "onClass": "bg-bg",
    "light": 5.06,
    "dark": 6.08
  },
  {
    "text": "text",
    "on": "surface",
    "min": 4.5,
    "textClass": "text-text",
    "onClass": "bg-surface",
    "light": 17.72,
    "dark": 15.03
  },
  {
    "text": "text-2",
    "on": "surface",
    "min": 4.5,
    "textClass": "text-text-2",
    "onClass": "bg-surface",
    "light": 8.62,
    "dark": 8.63
  },
  {
    "text": "text-3",
    "on": "surface",
    "min": 4.5,
    "textClass": "text-text-3",
    "onClass": "bg-surface",
    "light": 5.42,
    "dark": 5.6
  },
  {
    "text": "text",
    "on": "sunken",
    "min": 4.5,
    "textClass": "text-text",
    "onClass": "bg-sunken",
    "light": 15.25,
    "dark": 17.25
  },
  {
    "text": "text-2",
    "on": "sunken",
    "min": 4.5,
    "textClass": "text-text-2",
    "onClass": "bg-sunken",
    "light": 7.42,
    "dark": 9.9
  },
  {
    "text": "text-3",
    "on": "sunken",
    "min": 4.5,
    "textClass": "text-text-3",
    "onClass": "bg-sunken",
    "light": 4.67,
    "dark": 6.43
  },
  {
    "text": "on-inverse",
    "on": "inverse",
    "min": 4.5,
    "textClass": "text-on-inverse",
    "onClass": "bg-inverse",
    "light": 17.72,
    "dark": 15.85
  },
  {
    "text": "on-inverse",
    "on": "turn",
    "min": 4.5,
    "textClass": "text-on-inverse",
    "onClass": "bg-turn",
    "light": 5.18,
    "dark": 8.06
  },
  {
    "text": "on-inverse",
    "on": "accent",
    "min": 4.5,
    "textClass": "text-on-inverse",
    "onClass": "bg-accent",
    "light": 5.17,
    "dark": 7.3
  },
  {
    "text": "on-inverse",
    "on": "stop",
    "min": 4.5,
    "textClass": "text-on-inverse",
    "onClass": "bg-stop",
    "light": 6.47,
    "dark": 6.4
  },
  {
    "text": "turn-inverse",
    "on": "inverse",
    "min": 4.5,
    "textClass": "text-turn-inverse",
    "onClass": "bg-inverse",
    "light": 8.06,
    "dark": 4.63
  },
  {
    "text": "turn",
    "on": "turn-bg",
    "min": 4.5,
    "textClass": "text-turn",
    "onClass": "bg-turn-bg",
    "light": 4.75,
    "dark": 7.4
  },
  {
    "text": "turn",
    "on": "surface",
    "min": 4.5,
    "textClass": "text-turn",
    "onClass": "bg-surface",
    "light": 5.18,
    "dark": 7.64
  },
  {
    "text": "turn",
    "on": "bg",
    "min": 4.5,
    "textClass": "text-turn",
    "onClass": "bg-bg",
    "light": 4.83,
    "dark": 8.29
  },
  {
    "text": "ok",
    "on": "ok-bg",
    "min": 4.5,
    "textClass": "text-ok",
    "onClass": "bg-ok-bg",
    "light": 4.54,
    "dark": 7.06
  },
  {
    "text": "ok",
    "on": "surface",
    "min": 4.5,
    "textClass": "text-ok",
    "onClass": "bg-surface",
    "light": 5.02,
    "dark": 7.44
  },
  {
    "text": "ok",
    "on": "bg",
    "min": 4.5,
    "textClass": "text-ok",
    "onClass": "bg-bg",
    "light": 4.68,
    "dark": 8.07
  },
  {
    "text": "stop",
    "on": "stop-bg",
    "min": 4.5,
    "textClass": "text-stop",
    "onClass": "bg-stop-bg",
    "light": 5.77,
    "dark": 6.13
  },
  {
    "text": "stop",
    "on": "surface",
    "min": 4.5,
    "textClass": "text-stop",
    "onClass": "bg-surface",
    "light": 6.47,
    "dark": 6.07
  },
  {
    "text": "stop",
    "on": "bg",
    "min": 4.5,
    "textClass": "text-stop",
    "onClass": "bg-bg",
    "light": 6.04,
    "dark": 6.59
  },
  {
    "text": "accent",
    "on": "surface",
    "min": 4.5,
    "textClass": "text-accent",
    "onClass": "bg-surface",
    "light": 5.17,
    "dark": 6.92
  },
  {
    "text": "accent",
    "on": "bg",
    "min": 4.5,
    "textClass": "text-accent",
    "onClass": "bg-bg",
    "light": 4.82,
    "dark": 7.51
  },
  {
    "text": "mark",
    "on": "bg",
    "min": 3,
    "textClass": "text-mark",
    "onClass": "bg-bg",
    "light": 3.41,
    "dark": 3.62
  },
  {
    "text": "mark",
    "on": "surface",
    "min": 3,
    "textClass": "text-mark",
    "onClass": "bg-surface",
    "light": 3.65,
    "dark": 3.34
  },
  {
    "text": "mark",
    "on": "sunken",
    "min": 3,
    "textClass": "text-mark",
    "onClass": "bg-sunken",
    "light": 3.14,
    "dark": 3.83
  }
];
