// Diseños guardados de "Imagen a llavero". `state` es el JSON del editor comprimido
// con gzip por el navegador; el servidor no lo interpreta. No hay tope de cantidad.
import { db } from "./client";

export interface KeychainDesignSummary {
  id: number;
  name: string;
  updated_at: string;
}

export interface KeychainDesignData {
  name?: string;
  thumbnail?: Uint8Array;
  state?: Uint8Array;
}

export const listKeychainDesigns = () =>
  db.query<KeychainDesignSummary, []>("SELECT id, name, updated_at FROM keychain_designs ORDER BY updated_at DESC, id DESC").all();

export const getKeychainThumbnail = (id: number) =>
  db.query<{ thumbnail: Uint8Array }, [number]>("SELECT thumbnail FROM keychain_designs WHERE id = ?").get(id)?.thumbnail;

export const getKeychainState = (id: number) =>
  db.query<{ name: string; state: Uint8Array }, [number]>("SELECT name, state FROM keychain_designs WHERE id = ?").get(id);

export const createKeychainDesign = (name: string, thumbnail: Uint8Array, state: Uint8Array) =>
  Number(db.run("INSERT INTO keychain_designs (name, thumbnail, state) VALUES (?, ?, ?)", [name, thumbnail, state]).lastInsertRowid);

/** Cambia sólo lo que venga. Devuelve false si el diseño ya no existe. */
export const updateKeychainDesign = (id: number, data: KeychainDesignData) =>
  db.run(
    `UPDATE keychain_designs
     SET name = COALESCE(?, name), thumbnail = COALESCE(?, thumbnail), state = COALESCE(?, state),
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
     WHERE id = ?`,
    [data.name ?? null, data.thumbnail ?? null, data.state ?? null, id],
  ).changes > 0;

export const deleteKeychainDesign = (id: number) => db.run("DELETE FROM keychain_designs WHERE id = ?", [id]).changes > 0;
