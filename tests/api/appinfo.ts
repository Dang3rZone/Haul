import { mkdirSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";

/** Writes the console's appinfo.db under `root` with each title's `_metadata_path`: `/user/app/<ID>/sce_sys` for a
 * loader's registration, `/user/appmeta/<ID>` for an install. */
export function appinfo(root: string, metadata: Record<string, string>) {
  const dir = join(root, "system_data/priv/mms");
  mkdirSync(dir, { recursive: true });
  rmSync(join(dir, "appinfo.db"), { force: true });
  const db = new DatabaseSync(join(dir, "appinfo.db"));
  db.exec("CREATE TABLE tbl_appinfo(titleId TEXT NOT NULL,metaDataId TEXT,key INT NOT NULL,val,PRIMARY KEY(titleId, metaDataId, key));");
  const add = db.prepare("INSERT INTO tbl_appinfo VALUES (?, ?, ?, ?)");
  for (const [id, path] of Object.entries(metadata)) {
    add.run(id, "prior:internal:0", "#_size", 1000);
    add.run(id, "prior:internal:0", "_metadata_path", path);
  }
  db.close();
}

export const registered = (id: string) => `/user/app/${id}/sce_sys`;
