// Arquivos embutidos no bundle do main pelo Vite (`?raw`), como a página do celular.
declare module '*?raw' {
  const content: string;
  export default content;
}
