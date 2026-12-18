// Controllo dei moduli uguale in tutto il gestionale.
//
// - Accanto al nome di ogni campo obbligatorio compare un asterisco rosso.
// - Premendo il pulsante di salvataggio, i campi obbligatori vuoti (o con un
//   valore non valido) si colorano di rosso, sotto compare la spiegazione e il
//   cursore va sul primo da sistemare: il modulo non viene inviato.
// - La scritta sparisce appena il campo viene compilato.
// - Gli errori che arrivano dal server per un campo preciso vengono mostrati
//   sotto quel campo (il campo si riconosce dall'attributo name).
//
// Un campo è obbligatorio se ha l'attributo `required`. Per i controlli fatti
// a pulsanti si usa `data-required` sul contenitore con un `data-value`.
// Un modulo con data-validate="off" viene lasciato com'è.

export const REQUIRED_MESSAGE = "Questo campo è obbligatorio.";
const CONTROLS = "input, select, textarea, [data-required]";
let activeForm = null;
const escapeValue = (value) =>
  globalThis.CSS?.escape ? globalThis.CSS.escape(value) : String(value).replace(/["\\]/g, "\\$&");
let activeAt = 0;

function labelOf(control) {
  if (control.id) {
    const byFor = document.querySelector(`label[for="${escapeValue(control.id)}"]`);
    if (byFor) return byFor;
  }
  return control.closest("label") || control.closest(".field") || null;
}

function isVisible(element) {
  if (typeof element.checkVisibility === "function") return element.checkVisibility();
  return !!(element.offsetWidth || element.offsetHeight || element.getClientRects().length);
}

function isRequired(control) {
  return control.required || control.hasAttribute("data-required");
}

// Asterisco subito dopo il nome del campo. Se il nome è testo semplice dentro
// l'etichetta, lo mettiamo in un piccolo contenitore insieme all'asterisco così
// restano sulla stessa riga (il testo resta lo stesso nodo, React continua ad aggiornarlo).
function markRequired(control) {
  const label = labelOf(control);
  if (!label || label.querySelector(":scope .required-mark")) return;
  const mark = document.createElement("span");
  mark.className = "required-mark";
  mark.setAttribute("aria-hidden", "true");
  mark.textContent = "*";
  const firstText = [...label.childNodes].find(
    (node) => node.nodeType === Node.TEXT_NODE && node.textContent.trim(),
  );
  if (firstText) {
    const title = document.createElement("span");
    title.className = "required-title";
    label.insertBefore(title, firstText);
    title.appendChild(firstText);
    title.appendChild(mark);
    return;
  }
  const title = [...label.children].find(
    (child) => child.matches("span, b, strong, em") && child.textContent.trim(),
  );
  if (title && !title.contains(control)) title.appendChild(mark);
}

function unmarkRequired(control) {
  const label = labelOf(control);
  const mark = label?.querySelector(":scope .required-mark");
  if (!mark) return;
  const title = mark.parentElement;
  mark.remove();
  if (title?.classList.contains("required-title")) {
    // Rimette il testo dov'era.
    while (title.firstChild) title.parentNode.insertBefore(title.firstChild, title);
    title.remove();
  }
}

function errorAnchor(control) {
  // L'errore va sotto il controllo; se il controllo è in un gruppo (es. con un
  // pulsante "+" accanto), va sotto tutto il gruppo.
  const group = control.closest("[data-field-group]");
  if (group) return group;
  const label = control.closest("label");
  let node = control;
  if (label) {
    while (node.parentElement && node.parentElement !== label) node = node.parentElement;
  }
  return node;
}

export function showFieldError(control, message) {
  clearFieldError(control);
  control.setAttribute("aria-invalid", "true");
  const note = document.createElement("small");
  note.className = "field-error";
  note.setAttribute("role", "alert");
  note.textContent = message;
  const anchor = errorAnchor(control);
  anchor.insertAdjacentElement("afterend", note);
  control.__fieldError = note;
}

export function clearFieldError(control) {
  control.removeAttribute("aria-invalid");
  control.__fieldError?.remove();
  control.__fieldError = null;
}

function clearFormErrors(form) {
  form.querySelectorAll("[aria-invalid='true']").forEach(clearFieldError);
  form.querySelectorAll(".field-error").forEach((note) => note.remove());
}

function valueOf(control) {
  if (control.hasAttribute("data-required") && !("value" in control)) return control.dataset.value || "";
  if (control.type === "checkbox" || control.type === "radio") return control.checked ? "on" : "";
  return String(control.value ?? "").trim();
}

function problemOf(control) {
  if (control.disabled || !isVisible(control)) return null;
  if (isRequired(control) && !valueOf(control)) return REQUIRED_MESSAGE;
  const validity = control.validity;
  if (!validity || validity.valid) return null;
  if (validity.badInput)
    return control.type === "number" ? "Inserisci un numero valido." : "Valore non valido.";
  if (validity.typeMismatch)
    return control.type === "email" ? "Inserisci un indirizzo email valido." : "Valore non valido.";
  if (validity.rangeUnderflow)
    return Number(control.min) > 0 ? `Deve essere almeno ${control.min}.` : "Non può essere negativo.";
  if (validity.rangeOverflow) return `Deve essere al massimo ${control.max}.`;
  if (validity.stepMismatch) return "Valore non valido.";
  if (validity.patternMismatch) return control.title || "Formato non valido.";
  if (validity.tooShort) return `Troppo corto: almeno ${control.minLength} caratteri.`;
  if (validity.tooLong) return `Testo troppo lungo: al massimo ${control.maxLength} caratteri.`;
  return null;
}

// Controlla un modulo: true se si può inviare.
export function validateForm(form) {
  clearFormErrors(form);
  const problems = [];
  form.querySelectorAll(CONTROLS).forEach((control) => {
    const problem = problemOf(control);
    if (problem) problems.push([control, problem]);
  });
  problems.forEach(([control, problem]) => showFieldError(control, problem));
  if (problems.length) {
    const [first] = problems[0];
    first.scrollIntoView?.({ block: "center", behavior: "smooth" });
    if (typeof first.focus === "function") first.focus({ preventScroll: true });
    return false;
  }
  return true;
}

// Errori del server: li mette sotto i campi del modulo appena inviato.
// Restituisce i campi che non ha trovato nel modulo.
export function showServerFieldErrors(fields) {
  const entries = Object.entries(fields || {});
  if (!entries.length || !activeForm || !document.contains(activeForm) || Date.now() - activeAt > 30000) {
    return entries.map(([field]) => field);
  }
  const missing = [];
  let first = null;
  entries.forEach(([field, message]) => {
    const control =
      activeForm.querySelector(`[name="${escapeValue(field)}"]`) ||
      activeForm.querySelector(`[data-field="${escapeValue(field)}"]`);
    if (!control) {
      missing.push(field);
      return;
    }
    showFieldError(control, message);
    first = first || control;
  });
  if (first) {
    first.scrollIntoView?.({ block: "center", behavior: "smooth" });
    first.focus?.({ preventScroll: true });
  }
  return missing;
}

function refreshMarks(root) {
  root.querySelectorAll?.("form").forEach((form) => {
    if (form.dataset.validate === "off") return;
    form.noValidate = true;
  });
  root.querySelectorAll?.(CONTROLS).forEach((control) => {
    if (control.closest("form[data-validate='off']")) return;
    if (isRequired(control)) markRequired(control);
    else unmarkRequired(control);
  });
}

let installed = false;

export function installFormValidation() {
  if (installed || typeof document === "undefined") return;
  installed = true;

  document.addEventListener(
    "submit",
    (event) => {
      const form = event.target;
      if (!(form instanceof HTMLFormElement) || form.dataset.validate === "off") return;
      if (!validateForm(form)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        event.stopPropagation();
        return;
      }
      activeForm = form;
      activeAt = Date.now();
    },
    true,
  );

  const clearOnChange = (event) => {
    const control = event.target;
    if (control?.getAttribute?.("aria-invalid") === "true") clearFieldError(control);
    const group = control?.closest?.("[data-required]");
    if (group?.getAttribute("aria-invalid") === "true") clearFieldError(group);
  };
  document.addEventListener("input", clearOnChange, true);
  document.addEventListener("change", clearOnChange, true);
  document.addEventListener("click", clearOnChange, true);

  let scheduled = false;
  const observer = new MutationObserver(() => {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => {
      scheduled = false;
      refreshMarks(document);
    });
  });
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["required", "data-required", "disabled"],
  });
  refreshMarks(document);
}
