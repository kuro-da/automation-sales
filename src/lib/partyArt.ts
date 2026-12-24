// Original artwork is bundled for the eight built-in teams. Uploaded art takes precedence.
const teams = new Set(["agency", "sports", "war", "oa", "web", "food", "meat", "agri"]);

export function partyPortrait(id: string, role: string) {
  if (!teams.has(id) || (id === "meat" && role === "manager")) return null;
  return `/party/${id}_${role}.webp`;
}

export function partyBackdrop(id: string, version?: string) {
  if (version) return `/api/world-art/${id}?v=${encodeURIComponent(version)}`;
  if (id === "meat") return "/lounge/port.webp";
  if (id === "agri") return "/agri_map.webp";
  if (!teams.has(id) || id === "food") return undefined;
  return `/party/${id}_thumb.webp`;
}
