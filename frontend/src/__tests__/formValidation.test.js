// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { REQUIRED_MESSAGE, installFormValidation, showServerFieldErrors } from "../formValidation";

// jsdom non calcola il layout: consideriamo visibili tutti i campi.
Element.prototype.checkVisibility = function () {
  return !this.closest("[hidden]");
};

const flush = () => new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));

function renderForm(html) {
  document.body.innerHTML = `<form id="f">${html}<button type="submit">Salva</button></form>`;
  const form = document.getElementById("f");
  const onSubmit = vi.fn((event) => event.preventDefault());
  form.addEventListener("submit", onSubmit);
  return { form, onSubmit };
}

function submit(form) {
  form.querySelector("button[type=submit]").click();
}

beforeAll(() => installFormValidation());
beforeEach(() => {
  document.body.innerHTML = "";
});

describe("campi obbligatori", () => {
  it("mette l'asterisco accanto al nome dei campi obbligatori", async () => {
    renderForm(
      `<label>Nome<input name="first_name" required /></label><label>Note<input name="notes" /></label>`,
    );
    await flush();
    const labels = document.querySelectorAll("label");
    expect(labels[0].querySelector(".required-title").textContent).toBe("Nome*");
    expect(labels[1].querySelector(".required-mark")).toBeNull();
  });

  it("blocca l'invio e scrive l'errore in rosso sotto il campo vuoto", async () => {
    const { form, onSubmit } = renderForm(
      `<label>Nome<input name="first_name" required /></label><label>Cognome<input name="last_name" required value="Rossi" /></label>`,
    );
    await flush();
    submit(form);
    expect(onSubmit).not.toHaveBeenCalled();
    const input = form.querySelector("[name=first_name]");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(input.nextElementSibling.textContent).toBe(REQUIRED_MESSAGE);
    expect(form.querySelector("[name=last_name]").getAttribute("aria-invalid")).toBeNull();
    expect(document.activeElement).toBe(input);
  });

  it("toglie l'errore appena il campo viene compilato", async () => {
    const { form } = renderForm(`<label>Nome<input name="first_name" required /></label>`);
    await flush();
    submit(form);
    const input = form.querySelector("input");
    input.value = "Anna";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    expect(input.getAttribute("aria-invalid")).toBeNull();
    expect(form.querySelector(".field-error")).toBeNull();
  });

  it("invia il modulo quando è tutto compilato", async () => {
    const { form, onSubmit } = renderForm(
      `<label>Nome<input name="first_name" required value="Anna" /></label>`,
    );
    await flush();
    submit(form);
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it("controlla email e numeri con messaggi in italiano", async () => {
    const { form } = renderForm(
      `<label>Email<input name="email" type="email" value="pippo" /></label><label>Prezzo<input name="amount" type="number" min="0.01" value="0" /></label>`,
    );
    await flush();
    submit(form);
    const errors = [...form.querySelectorAll(".field-error")].map((note) => note.textContent);
    expect(errors).toEqual(["Inserisci un indirizzo email valido.", "Deve essere almeno 0.01."]);
  });

  it("con un pulsante accanto al campo, l'errore va sotto tutto il gruppo", async () => {
    const { form } = renderForm(
      `<label>Categoria<span class="select-with-add"><select name="category" required><option value=""></option></select><button type="button">+</button></span></label>`,
    );
    await flush();
    submit(form);
    expect(form.querySelector(".select-with-add").nextElementSibling.className).toBe("field-error");
  });
});

describe("errori del server", () => {
  it("li mostra sotto il campo giusto del modulo appena inviato", async () => {
    const { form } = renderForm(
      `<label>Partita IVA<input name="vat_number" value="IT1" /></label><label>Prezzo<input name="sale_price" data-field="amount" value="0" /></label>`,
    );
    await flush();
    submit(form);
    const missing = showServerFieldErrors({
      vat_number: "Esiste già un fornitore con questa partita IVA.",
      amount: "Il prezzo di vendita deve essere maggiore di zero.",
      altro: "Campo non nel modulo",
    });
    expect(missing).toEqual(["altro"]);
    const notes = [...form.querySelectorAll(".field-error")].map((note) => note.textContent);
    expect(notes).toEqual([
      "Esiste già un fornitore con questa partita IVA.",
      "Il prezzo di vendita deve essere maggiore di zero.",
    ]);
  });
});

describe("allineamento dei campi", () => {
  it("la scritta rossa non occupa spazio nella riga e lo spazio torna com'era", async () => {
    const { form } = renderForm(
      `<label>Nome<input name="first_name" required /></label><label>Cognome<input name="last_name" /></label>`,
    );
    form.style.rowGap = "4px";
    await flush();
    submit(form);
    const note = form.querySelector(".field-error");
    expect(note.parentElement.hasAttribute("data-error-host")).toBe(true);
    const css = readFileSync("src/forms.css", "utf8");
    expect(css).toMatch(/\.field-error \{[^}]*position: absolute/);
    const input = form.querySelector("[name=first_name]");
    input.value = "Anna";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    expect(form.style.rowGap).toBe("4px");
  });
});
