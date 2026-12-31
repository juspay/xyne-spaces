import "./lib/zodConfig";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { App } from "./App";
import { PasskeyNotice } from "./components/PasskeyNotice";
import { ErrorBoundary } from "./components/ErrorBoundary";
import "./index.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary>
      <BrowserRouter basename="/claw">
        <App />
        <PasskeyNotice />
      </BrowserRouter>
    </ErrorBoundary>
  </StrictMode>,
);
