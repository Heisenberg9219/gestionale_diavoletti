import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";
import "./mobile.css";
import App from "./App";
import { installFormValidation } from "./formValidation";
// Il tema va caricato dopo le pagine, così il nuovo aspetto vale ovunque.
import "./theme.css";
import "./forms.css";

installFormValidation();

createRoot(document.getElementById("root")).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
