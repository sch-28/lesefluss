import { createRoot } from "react-dom/client";
import { Route } from "../../../apps/web/src/routes/privacy/index";
import "../../../apps/web/src/styles/app.css";

const Page = Route.options.component;
const root = document.getElementById("root");
if (!Page || !root) throw new Error("the website's privacy route has no component");
createRoot(root).render(<Page />);
