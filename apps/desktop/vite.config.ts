import {defineConfig} from "vite";
import tailwindcss from "@tailwindcss/vite";
import {fileURLToPath} from "node:url";
export default defineConfig({plugins:[tailwindcss()],resolve:{alias:{"@":fileURLToPath(new URL("./renderer",import.meta.url))}},base:"./",server:{host:"127.0.0.1",port:5174,strictPort:true},build:{outDir:"dist"}});
