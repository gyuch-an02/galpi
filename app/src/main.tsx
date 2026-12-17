import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";
import App from "./App";
import PhoneApp from "./PhoneApp";
import { isPhone } from "./engine";

createRoot(document.getElementById("root")!).render(<StrictMode>{isPhone() ? <PhoneApp /> : <App />}</StrictMode>);
