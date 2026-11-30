// Dados do evento e preço do convite. Tudo pode ser trocado por variável
// de ambiente no Railway, sem mexer no código.
export const EVENTO = {
  nome: process.env.EVENTO_NOME || "Que Nasça em Nós · Luau Especial de Natal",
  data: process.env.EVENTO_DATA || "Domingo, 20 de dezembro de 2026, às 16h30",
  local: process.env.EVENTO_LOCAL || "Praça Antônio Naldi, 6 · Quiririm",
  descricao: process.env.EVENTO_DESCRICAO || "Teatro de Natal, show acústico com a banda Sacrare e venda de alimentos no local.",
  precoCentavos: Number(process.env.CONVITE_PRECO_CENTAVOS) || 1500,
  // Combo: preço do grupo inteiro (4 pessoas a R$ 10), com 1 kg de alimento por pessoa.
  pessoasCombo: 4,
  precoComboCentavos: Number(process.env.CONVITE_PRECO_COMBO_CENTAVOS) || 4000,
  maxPorPedido: Number(process.env.CONVITE_MAX_POR_PEDIDO) || 20,
  // limite total de convites vendidos (0 = sem limite)
  limiteTotal: Number(process.env.CONVITE_LIMITE_TOTAL) || 0,
};

export const urlFrontend = () => process.env.FRONTEND_URL || "http://localhost:5173";
export const urlBackend = () => process.env.BACKEND_URL || "https://adonai-production-7dcf.up.railway.app";
