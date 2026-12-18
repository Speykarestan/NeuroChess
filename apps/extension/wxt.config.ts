import { defineConfig } from "wxt";
export default defineConfig({
  modules: ["@wxt-dev/module-react"],
  manifestVersion: 3,
  manifest: {
    name: "NeuroChess · Bot practice",
    description:
      "راهنمای تمرین مقابل کامپیوتر با استاک‌فیش و مایا، متصل به سرور محلی شما",
    permissions: ["storage"],
    host_permissions: ["http://127.0.0.1/*"],
    action: { default_title: "NeuroChess · تمرین با کامپیوتر" },
    content_security_policy: {
      extension_pages:
        "script-src 'self'; object-src 'none'; connect-src http://127.0.0.1:*; base-uri 'none'",
    },
    minimum_chrome_version: "116",
  },
});
