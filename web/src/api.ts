export type Drive = {
  id: string;
  label: string;
  path: string;
  total: number;
  free: number;
};

export type Game = {
  drive: string;
  kind: "folder" | "image" | "payload";
  name: string;
  titleId: string | null;
  path: string;
  icon: boolean;
  size: number | null;
};

async function getJson<T>(url: string): Promise<T> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: ${response.status}`);
  return response.json();
}

const withPath = (endpoint: string, path: string) => `${endpoint}?path=${encodeURIComponent(path)}`;

export const fetchDrives = () => getJson<{ drives: Drive[] }>("/api/drives").then((r) => r.drives);
export const fetchGames = () => getJson<{ games: Game[] }>("/api/games").then((r) => r.games);
export const fetchSize = (path: string) => getJson<{ size: number }>(withPath("/api/size", path)).then((r) => r.size);
export const iconUrl = (path: string) => withPath("/api/icon", path);
