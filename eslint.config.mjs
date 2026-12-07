import firebaseRulesPlugin from "@firebase/eslint-plugin-security-rules";

export default [
  {
    ignores: ["dist/**/*", "node_modules/**/*", "deployments/**/*"],
  },
  firebaseRulesPlugin.configs["flat/recommended"],
];
