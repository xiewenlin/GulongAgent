export const KANBAN_DEFAULT_FONT_SIZE = 12;
export const KANBAN_PRESETS = Object.freeze([
  { style: "paper", name: "暖纸手记", accent: "#ad4f2b", ink: "#382414", paper: "#fbf5eb", fontSize: KANBAN_DEFAULT_FONT_SIZE },
  { style: "jade", name: "玉瓷", accent: "#176a5b", ink: "#17352f", paper: "#edf7f3", fontSize: KANBAN_DEFAULT_FONT_SIZE },
  { style: "sea", name: "海盐蓝", accent: "#22638e", ink: "#16334d", paper: "#edf6fb", fontSize: KANBAN_DEFAULT_FONT_SIZE },
  { style: "iris", name: "鸢尾紫", accent: "#67539b", ink: "#302647", paper: "#f4effa", fontSize: KANBAN_DEFAULT_FONT_SIZE },
  { style: "peach", name: "蜜桃日落", accent: "#a8475f", ink: "#462734", paper: "#fff0f1", fontSize: KANBAN_DEFAULT_FONT_SIZE },
  { style: "graphite", name: "铅笔灰", accent: "#455263", ink: "#212a34", paper: "#f2f4f6", fontSize: KANBAN_DEFAULT_FONT_SIZE },
  { style: "forest", name: "苔原绿", accent: "#536b2a", ink: "#28351a", paper: "#f1f4e5", fontSize: KANBAN_DEFAULT_FONT_SIZE },
].map((preset) => Object.freeze(preset)));
