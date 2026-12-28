import { cssVariables } from "@pierre/highlights/themes";
import { defineConfig } from "fumadocs-mdx/config";

// Every token colour is a CSS variable, so docs.css paints code with the site's own tokens.
export default defineConfig({
  mdxOptions: {
    rehypeCodeOptions: {
      theme: cssVariables,
      fallbackLanguage: "plaintext",
    },
  },
});
