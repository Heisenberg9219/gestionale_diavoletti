// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, errorFromResponse, request } from "../api";

const json = (status, body) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

afterEach(() => vi.restoreAllMocks());

describe("messaggi di errore delle chiamate", () => {
  it("usa il messaggio italiano del server e i campi", async () => {
    const error = await errorFromResponse(
      json(400, {
        error: {
          message: "Nome: questo campo è obbligatorio.",
          fields: { first_name: "Questo campo è obbligatorio." },
        },
      }),
    );
    expect(error).toBeInstanceOf(ApiError);
    expect(error.message).toBe("Nome: questo campo è obbligatorio.");
    expect(error.fields).toEqual({ first_name: "Questo campo è obbligatorio." });
  });

  it("server in aggiornamento", async () => {
    const error = await errorFromResponse(new Response("<html>Bad gateway</html>", { status: 502 }));
    expect(error.message).toMatch(/si sta aggiornando/);
  });

  it("file troppo grande", async () => {
    const error = await errorFromResponse(new Response("<html>413</html>", { status: 413 }));
    expect(error.message).toBe("Il file è troppo grande: il massimo è 25 MB.");
  });

  it("errore imprevisto senza testi tecnici", async () => {
    const error = await errorFromResponse(new Response("<html>500</html>", { status: 500 }));
    expect(error.message).not.toMatch(/backend|HTTP|server/i);
  });

  it("connessione assente", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(
      new TypeError("NetworkError when attempting to fetch resource."),
    );
    await expect(request("/sales/sales/")).rejects.toThrow(
      /Connessione al gestionale non riuscita|senza connessione/,
    );
  });

  it("non mostra mai [object Object] né codici HTTP", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(json(404, { detail: "Non trovato." }));
    await expect(request("/sales/sales/")).rejects.toThrow("Non trovato.");
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("", { status: 418 }));
    const error = await request("/sales/sales/").catch((caught) => caught);
    expect(error.message).not.toMatch(/HTTP|object/);
  });
});
