// scripts/design.mjs가 apps/web/src/styles/theme.css에서 만들어 낸 파일이다. 직접 고치지 않는다.
export type Token = { kind: string; group: string; name: string; value: string; light: string; dark: string; sample?: string };
export type Pair = { text: string; on: string; textClass: string; onClass: string; light: number; dark: number };

export const TOKENS: Token[] = [
  {
    "kind": "color",
    "group": "색: 바탕",
    "name": "chrome",
    "value": "light-dark(#e9ebf0, #0e0e10)",
    "light": "#e9ebf0",
    "dark": "#0e0e10",
    "sample": "bg-chrome"
  },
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
    "name": "tray",
    "value": "light-dark(#eceef2, #19191c)",
    "light": "#eceef2",
    "dark": "#19191c",
    "sample": "bg-tray"
  },
  {
    "kind": "color",
    "group": "색: 바탕",
    "name": "sunken",
    "value": "light-dark(#f1f2f5, #121214)",
    "light": "#f1f2f5",
    "dark": "#121214",
    "sample": "bg-sunken"
  },
  {
    "kind": "color",
    "group": "색: 바탕",
    "name": "raised",
    "value": "light-dark(#e9ebef, #2a2a30)",
    "light": "#e9ebef",
    "dark": "#2a2a30",
    "sample": "bg-raised"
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
    "group": "색: 글자",
    "name": "text",
    "value": "light-dark(#18181b, #f2f2f4)",
    "light": "#18181b",
    "dark": "#f2f2f4",
    "sample": "bg-text"
  },
  {
    "kind": "color",
    "group": "색: 글자",
    "name": "text-2",
    "value": "light-dark(#4b4b55, #b9b9c2)",
    "light": "#4b4b55",
    "dark": "#b9b9c2",
    "sample": "bg-text-2"
  },
  {
    "kind": "color",
    "group": "색: 글자",
    "name": "text-3",
    "value": "light-dark(#696974, #9494a0)",
    "light": "#696974",
    "dark": "#9494a0",
    "sample": "bg-text-3"
  },
  {
    "kind": "color",
    "group": "색: 글자",
    "name": "mark",
    "value": "light-dark(#a0a0aa, #5c5c66)",
    "light": "#a0a0aa",
    "dark": "#5c5c66",
    "sample": "bg-mark"
  },
  {
    "kind": "color",
    "group": "색: 글자",
    "name": "on-inverse",
    "value": "light-dark(#ffffff, #18181b)",
    "light": "#ffffff",
    "dark": "#18181b",
    "sample": "bg-on-inverse"
  },
  {
    "kind": "color",
    "group": "색: 글자",
    "name": "on-fill",
    "value": "light-dark(#ffffff, #ffffff)",
    "light": "#ffffff",
    "dark": "#ffffff",
    "sample": "bg-on-fill"
  },
  {
    "kind": "color",
    "group": "색: 사람 차례",
    "name": "turn",
    "value": "light-dark(#e8590c, #ff7a2f)",
    "light": "#e8590c",
    "dark": "#ff7a2f",
    "sample": "bg-turn"
  },
  {
    "kind": "color",
    "group": "색: 사람 차례",
    "name": "turn-fill",
    "value": "light-dark(#c2410c, #c2410c)",
    "light": "#c2410c",
    "dark": "#c2410c",
    "sample": "bg-turn-fill"
  },
  {
    "kind": "color",
    "group": "색: 사람 차례",
    "name": "turn-ink",
    "value": "light-dark(#c2410c, #ff9354)",
    "light": "#c2410c",
    "dark": "#ff9354",
    "sample": "bg-turn-ink"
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
    "name": "turn-line",
    "value": "light-dark(rgb(194 65 12 / 0.3), rgb(255 147 84 / 0.35))",
    "light": "rgb(194 65 12 / 0.3)",
    "dark": "rgb(255 147 84 / 0.35)",
    "sample": "bg-turn-line"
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
    "group": "색: 링크와 포커스",
    "name": "link",
    "value": "light-dark(#2563eb, #7aa5ff)",
    "light": "#2563eb",
    "dark": "#7aa5ff",
    "sample": "bg-link"
  },
  {
    "kind": "color",
    "group": "색: 업무 상태",
    "name": "st-todo",
    "value": "light-dark(#9a9aa6, #7d7d89)",
    "light": "#9a9aa6",
    "dark": "#7d7d89",
    "sample": "bg-st-todo"
  },
  {
    "kind": "color",
    "group": "색: 업무 상태",
    "name": "st-doing",
    "value": "light-dark(#2f6fed, #7aa5ff)",
    "light": "#2f6fed",
    "dark": "#7aa5ff",
    "sample": "bg-st-doing"
  },
  {
    "kind": "color",
    "group": "색: 업무 상태",
    "name": "st-review",
    "value": "light-dark(#7c4ddb, #a98bf2)",
    "light": "#7c4ddb",
    "dark": "#a98bf2",
    "sample": "bg-st-review"
  },
  {
    "kind": "color",
    "group": "색: 업무 상태",
    "name": "st-done",
    "value": "light-dark(#1a8a47, #4cc27a)",
    "light": "#1a8a47",
    "dark": "#4cc27a",
    "sample": "bg-st-done"
  },
  {
    "kind": "color",
    "group": "색: 우선순위",
    "name": "pri-urgent",
    "value": "light-dark(#b91c1c, #f87171)",
    "light": "#b91c1c",
    "dark": "#f87171",
    "sample": "bg-pri-urgent"
  },
  {
    "kind": "color",
    "group": "색: 우선순위",
    "name": "pri-high",
    "value": "light-dark(#e8590c, #ff7a2f)",
    "light": "#e8590c",
    "dark": "#ff7a2f",
    "sample": "bg-pri-high"
  },
  {
    "kind": "color",
    "group": "색: 우선순위",
    "name": "pri-low",
    "value": "light-dark(#b4b4bd, #5c5c66)",
    "light": "#b4b4bd",
    "dark": "#5c5c66",
    "sample": "bg-pri-low"
  },
  {
    "kind": "color",
    "group": "색: 사람과 AI 팀원, 요청 유형을 구분하는 여덟 가지",
    "name": "tint-violet",
    "value": "light-dark(#e9e3fb, #2b2247)",
    "light": "#e9e3fb",
    "dark": "#2b2247",
    "sample": "bg-tint-violet"
  },
  {
    "kind": "color",
    "group": "색: 사람과 AI 팀원, 요청 유형을 구분하는 여덟 가지",
    "name": "tint-violet-ink",
    "value": "light-dark(#5530b8, #bda8f5)",
    "light": "#5530b8",
    "dark": "#bda8f5",
    "sample": "bg-tint-violet-ink"
  },
  {
    "kind": "color",
    "group": "색: 사람과 AI 팀원, 요청 유형을 구분하는 여덟 가지",
    "name": "tint-blue",
    "value": "light-dark(#dbe8fd, #1a2a4a)",
    "light": "#dbe8fd",
    "dark": "#1a2a4a",
    "sample": "bg-tint-blue"
  },
  {
    "kind": "color",
    "group": "색: 사람과 AI 팀원, 요청 유형을 구분하는 여덟 가지",
    "name": "tint-blue-ink",
    "value": "light-dark(#1c4fb5, #9dbcf8)",
    "light": "#1c4fb5",
    "dark": "#9dbcf8",
    "sample": "bg-tint-blue-ink"
  },
  {
    "kind": "color",
    "group": "색: 사람과 AI 팀원, 요청 유형을 구분하는 여덟 가지",
    "name": "tint-teal",
    "value": "light-dark(#d3f1ea, #12302b)",
    "light": "#d3f1ea",
    "dark": "#12302b",
    "sample": "bg-tint-teal"
  },
  {
    "kind": "color",
    "group": "색: 사람과 AI 팀원, 요청 유형을 구분하는 여덟 가지",
    "name": "tint-teal-ink",
    "value": "light-dark(#0f6a5c, #7fd6c5)",
    "light": "#0f6a5c",
    "dark": "#7fd6c5",
    "sample": "bg-tint-teal-ink"
  },
  {
    "kind": "color",
    "group": "색: 사람과 AI 팀원, 요청 유형을 구분하는 여덟 가지",
    "name": "tint-pink",
    "value": "light-dark(#fbe3ee, #3a1a29)",
    "light": "#fbe3ee",
    "dark": "#3a1a29",
    "sample": "bg-tint-pink"
  },
  {
    "kind": "color",
    "group": "색: 사람과 AI 팀원, 요청 유형을 구분하는 여덟 가지",
    "name": "tint-pink-ink",
    "value": "light-dark(#a3215f, #f2a0c4)",
    "light": "#a3215f",
    "dark": "#f2a0c4",
    "sample": "bg-tint-pink-ink"
  },
  {
    "kind": "color",
    "group": "색: 사람과 AI 팀원, 요청 유형을 구분하는 여덟 가지",
    "name": "tint-green",
    "value": "light-dark(#dcf3e3, #15301f)",
    "light": "#dcf3e3",
    "dark": "#15301f",
    "sample": "bg-tint-green"
  },
  {
    "kind": "color",
    "group": "색: 사람과 AI 팀원, 요청 유형을 구분하는 여덟 가지",
    "name": "tint-green-ink",
    "value": "light-dark(#166534, #8fd9a8)",
    "light": "#166534",
    "dark": "#8fd9a8",
    "sample": "bg-tint-green-ink"
  },
  {
    "kind": "color",
    "group": "색: 사람과 AI 팀원, 요청 유형을 구분하는 여덟 가지",
    "name": "tint-lime",
    "value": "light-dark(#e6f3d2, #25300f)",
    "light": "#e6f3d2",
    "dark": "#25300f",
    "sample": "bg-tint-lime"
  },
  {
    "kind": "color",
    "group": "색: 사람과 AI 팀원, 요청 유형을 구분하는 여덟 가지",
    "name": "tint-lime-ink",
    "value": "light-dark(#476a12, #b9d77f)",
    "light": "#476a12",
    "dark": "#b9d77f",
    "sample": "bg-tint-lime-ink"
  },
  {
    "kind": "color",
    "group": "색: 사람과 AI 팀원, 요청 유형을 구분하는 여덟 가지",
    "name": "tint-yellow",
    "value": "light-dark(#f8eec4, #33290b)",
    "light": "#f8eec4",
    "dark": "#33290b",
    "sample": "bg-tint-yellow"
  },
  {
    "kind": "color",
    "group": "색: 사람과 AI 팀원, 요청 유형을 구분하는 여덟 가지",
    "name": "tint-yellow-ink",
    "value": "light-dark(#7a5a0a, #e2c45e)",
    "light": "#7a5a0a",
    "dark": "#e2c45e",
    "sample": "bg-tint-yellow-ink"
  },
  {
    "kind": "color",
    "group": "색: 사람과 AI 팀원, 요청 유형을 구분하는 여덟 가지",
    "name": "tint-slate",
    "value": "light-dark(#e1e5ee, #262b36)",
    "light": "#e1e5ee",
    "dark": "#262b36",
    "sample": "bg-tint-slate"
  },
  {
    "kind": "color",
    "group": "색: 사람과 AI 팀원, 요청 유형을 구분하는 여덟 가지",
    "name": "tint-slate-ink",
    "value": "light-dark(#37445c, #b3bdd0)",
    "light": "#37445c",
    "dark": "#b3bdd0",
    "sample": "bg-tint-slate-ink"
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
    "name": "prose",
    "value": "720px",
    "light": "720px",
    "dark": "720px",
    "sample": "max-w-prose"
  },
  {
    "kind": "container",
    "group": "글과 창의 폭",
    "name": "dialog",
    "value": "480px",
    "light": "480px",
    "dark": "480px",
    "sample": "max-w-dialog"
  },
  {
    "kind": "container",
    "group": "글과 창의 폭",
    "name": "page",
    "value": "1200px",
    "light": "1200px",
    "dark": "1200px",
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
    "on": "chrome",
    "textClass": "text-text",
    "onClass": "bg-chrome",
    "light": 14.85,
    "dark": 17.25
  },
  {
    "text": "text-2",
    "on": "chrome",
    "textClass": "text-text-2",
    "onClass": "bg-chrome",
    "light": 7.23,
    "dark": 9.9
  },
  {
    "text": "text-3",
    "on": "chrome",
    "textClass": "text-text-3",
    "onClass": "bg-chrome",
    "light": 4.55,
    "dark": 6.43
  },
  {
    "text": "text",
    "on": "bg",
    "textClass": "text-text",
    "onClass": "bg-bg",
    "light": 16.53,
    "dark": 16.3
  },
  {
    "text": "text-2",
    "on": "bg",
    "textClass": "text-text-2",
    "onClass": "bg-bg",
    "light": 8.04,
    "dark": 9.36
  },
  {
    "text": "text-3",
    "on": "bg",
    "textClass": "text-text-3",
    "onClass": "bg-bg",
    "light": 5.06,
    "dark": 6.08
  },
  {
    "text": "text",
    "on": "surface",
    "textClass": "text-text",
    "onClass": "bg-surface",
    "light": 17.72,
    "dark": 15.03
  },
  {
    "text": "text-2",
    "on": "surface",
    "textClass": "text-text-2",
    "onClass": "bg-surface",
    "light": 8.62,
    "dark": 8.63
  },
  {
    "text": "text-3",
    "on": "surface",
    "textClass": "text-text-3",
    "onClass": "bg-surface",
    "light": 5.42,
    "dark": 5.6
  },
  {
    "text": "text",
    "on": "tray",
    "textClass": "text-text",
    "onClass": "bg-tray",
    "light": 15.25,
    "dark": 15.69
  },
  {
    "text": "text-2",
    "on": "tray",
    "textClass": "text-text-2",
    "onClass": "bg-tray",
    "light": 7.42,
    "dark": 9.01
  },
  {
    "text": "text-3",
    "on": "tray",
    "textClass": "text-text-3",
    "onClass": "bg-tray",
    "light": 4.67,
    "dark": 5.85
  },
  {
    "text": "text",
    "on": "sunken",
    "textClass": "text-text",
    "onClass": "bg-sunken",
    "light": 15.83,
    "dark": 16.74
  },
  {
    "text": "text-2",
    "on": "sunken",
    "textClass": "text-text-2",
    "onClass": "bg-sunken",
    "light": 7.7,
    "dark": 9.61
  },
  {
    "text": "text-3",
    "on": "sunken",
    "textClass": "text-text-3",
    "onClass": "bg-sunken",
    "light": 4.84,
    "dark": 6.24
  },
  {
    "text": "text",
    "on": "raised",
    "textClass": "text-text",
    "onClass": "bg-raised",
    "light": 14.84,
    "dark": 12.76
  },
  {
    "text": "text-2",
    "on": "raised",
    "textClass": "text-text-2",
    "onClass": "bg-raised",
    "light": 7.22,
    "dark": 7.32
  },
  {
    "text": "text-3",
    "on": "raised",
    "textClass": "text-text-3",
    "onClass": "bg-raised",
    "light": 4.54,
    "dark": 4.76
  },
  {
    "text": "on-inverse",
    "on": "inverse",
    "textClass": "text-on-inverse",
    "onClass": "bg-inverse",
    "light": 17.72,
    "dark": 15.85
  },
  {
    "text": "on-fill",
    "on": "turn-fill",
    "textClass": "text-on-fill",
    "onClass": "bg-turn-fill",
    "light": 5.18,
    "dark": 5.18
  },
  {
    "text": "turn-ink",
    "on": "turn-bg",
    "textClass": "text-turn-ink",
    "onClass": "bg-turn-bg",
    "light": 4.75,
    "dark": 7.4
  },
  {
    "text": "turn-ink",
    "on": "surface",
    "textClass": "text-turn-ink",
    "onClass": "bg-surface",
    "light": 5.18,
    "dark": 7.64
  },
  {
    "text": "ok",
    "on": "ok-bg",
    "textClass": "text-ok",
    "onClass": "bg-ok-bg",
    "light": 4.54,
    "dark": 7.06
  },
  {
    "text": "ok",
    "on": "surface",
    "textClass": "text-ok",
    "onClass": "bg-surface",
    "light": 5.02,
    "dark": 7.44
  },
  {
    "text": "stop",
    "on": "stop-bg",
    "textClass": "text-stop",
    "onClass": "bg-stop-bg",
    "light": 5.77,
    "dark": 6.13
  },
  {
    "text": "stop",
    "on": "surface",
    "textClass": "text-stop",
    "onClass": "bg-surface",
    "light": 6.47,
    "dark": 6.07
  },
  {
    "text": "link",
    "on": "surface",
    "textClass": "text-link",
    "onClass": "bg-surface",
    "light": 5.17,
    "dark": 6.92
  },
  {
    "text": "link",
    "on": "bg",
    "textClass": "text-link",
    "onClass": "bg-bg",
    "light": 4.82,
    "dark": 7.51
  },
  {
    "text": "tint-violet-ink",
    "on": "tint-violet",
    "textClass": "text-tint-violet-ink",
    "onClass": "bg-tint-violet",
    "light": 6.73,
    "dark": 7.09
  },
  {
    "text": "tint-blue-ink",
    "on": "tint-blue",
    "textClass": "text-tint-blue-ink",
    "onClass": "bg-tint-blue",
    "light": 5.99,
    "dark": 7.45
  },
  {
    "text": "tint-teal-ink",
    "on": "tint-teal",
    "textClass": "text-tint-teal-ink",
    "onClass": "bg-tint-teal",
    "light": 5.42,
    "dark": 8.31
  },
  {
    "text": "tint-pink-ink",
    "on": "tint-pink",
    "textClass": "text-tint-pink-ink",
    "onClass": "bg-tint-pink",
    "light": 5.89,
    "dark": 7.8
  },
  {
    "text": "tint-green-ink",
    "on": "tint-green",
    "textClass": "text-tint-green-ink",
    "onClass": "bg-tint-green",
    "light": 6.1,
    "dark": 8.59
  },
  {
    "text": "tint-lime-ink",
    "on": "tint-lime",
    "textClass": "text-tint-lime-ink",
    "onClass": "bg-tint-lime",
    "light": 5.43,
    "dark": 8.68
  },
  {
    "text": "tint-yellow-ink",
    "on": "tint-yellow",
    "textClass": "text-tint-yellow-ink",
    "onClass": "bg-tint-yellow",
    "light": 5.47,
    "dark": 8.4
  },
  {
    "text": "tint-slate-ink",
    "on": "tint-slate",
    "textClass": "text-tint-slate-ink",
    "onClass": "bg-tint-slate",
    "light": 7.76,
    "dark": 7.5
  }
];
