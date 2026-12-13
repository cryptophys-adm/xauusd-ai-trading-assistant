import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import App from "./App";
import SpacetimeAmbient from "./components/SpacetimeAmbient";
import { WarRoomProvider } from "./lib/warroom";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <SpacetimeAmbient />
    <WarRoomProvider><App /></WarRoomProvider>
  </StrictMode>
);
