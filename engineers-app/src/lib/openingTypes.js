// مكتبة أحجام قياسية للأبواب والنوافذ — المهندس يختار من قائمة أحجام شائعة بدل عرض واحد ثابت
// بس (DOOR_W/WIN_W بـbuild3d.js). كل عنصر هون "عرض مقترح" فقط — opening.width يضل قابل
// للتعديل الحر لأي رقم عبر الحقل الرقمي جنب القائمة، نفس أسلوب DimensionField بـToolbar.jsx.
import { DOOR_W, WIN_W } from "./build3d";

export const DOOR_SIZE_PRESETS = [
  { id: "narrow", label: "Narrow door", width: 0.8 },
  { id: "standard", label: "Standard door", width: DOOR_W },
  { id: "wide", label: "Wide door", width: 1.0 },
  { id: "double", label: "Double door", width: 1.6 },
  { id: "sliding", label: "Sliding door", width: 1.2 },
];

export const WINDOW_SIZE_PRESETS = [
  { id: "small", label: "Small window", width: 0.6 },
  { id: "standard", label: "Standard window", width: WIN_W },
  { id: "wide", label: "Wide window", width: 1.5 },
  { id: "panoramic", label: "Panoramic window", width: 2.0 },
];

export function presetsForKind(kind) {
  return kind === "door" ? DOOR_SIZE_PRESETS : WINDOW_SIZE_PRESETS;
}

// بيطابق عرض رقمي مخزّن مع معرّف العنصر المقابل بالقائمة (لقيمة <select> الحالية)، أو
// "custom" إذا ما طابق أي عنصر بالضبط (عرض من قبل ما توجد هاد المكتبة، أو مكتوب يدوياً)
export function presetIdForWidth(kind, width) {
  const presets = presetsForKind(kind);
  const match = presets.find((p) => Math.abs(p.width - width) < 0.001);
  return match ? match.id : "custom";
}
