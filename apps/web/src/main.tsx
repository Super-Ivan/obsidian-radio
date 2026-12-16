import React from "react";
import ReactDOM from "react-dom/client";
import { App } from "./app";
import "./styles.css";
import "./station.css";

const container = document.querySelector<HTMLDivElement>("#app");

if (container) {
  ReactDOM.createRoot(container).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>
  );
}
