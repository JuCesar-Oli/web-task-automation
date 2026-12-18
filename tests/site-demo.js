// Sobe o site falso numa porta fixa para testes manuais: npm run site-demo
import { iniciarServidorTeste } from './servidor-teste.js';
const { base } = await iniciarServidorTeste(4321);
console.log(`Site de demonstração em ${base}/fluxo  (Ctrl+C para parar)`);
