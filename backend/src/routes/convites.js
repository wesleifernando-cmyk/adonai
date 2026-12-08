import { Router } from "express";
import QRCode from "qrcode";
import crypto from "node:crypto";
import { query } from "../db/pool.js";
import { exigirAdmin, exigirLogin, exigirPortaria } from "./auth.js";
import { criarPreferencia, buscarPagamentosPorReferencia } from "../services/mercadopago.js";
import { normalizarTelefone } from "../services/telefone.js";
import { EVENTO, urlBackend, urlFrontend } from "../config/evento.js";
import {
  aprovarPedido,
  convitesDoPedido,
  convitesReservados,
  criarPedido,
  enviarConvitePorEmail,
  normalizarCodigo,
  processarPagamentoConvite,
  refPedido,
  validarConvite,
} from "../services/convites.js";

const router = Router();

// Freio simples contra abuso do checkout (que é público): 10 pedidos por IP a cada 10 min.
const tentativas = new Map();
function limitar(req, res, next) {
  const ip = (req.headers["x-forwarded-for"] || req.ip || "").toString().split(",")[0].trim();
  const agora = Date.now();
  const lista = (tentativas.get(ip) || []).filter((t) => agora - t < 10 * 60_000);
  if (lista.length >= 10) return res.status(429).json({ erro: "Muitas tentativas. Aguarde alguns minutos." });
  lista.push(agora);
  tentativas.set(ip, lista);
  next();
}

const emailValido = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);

// Dados públicos do evento (página de compra).
router.get("/info", async (_req, res) => {
  try {
    const reservados = await convitesReservados();
    const restantes = EVENTO.limiteTotal ? Math.max(0, EVENTO.limiteTotal - reservados) : null;
    res.json({
      nome: EVENTO.nome,
      data: EVENTO.data,
      local: EVENTO.local,
      descricao: EVENTO.descricao,
      precoCentavos: EVENTO.precoCentavos,
      precoComboCentavos: EVENTO.precoComboCentavos,
      maxPorPedido: restantes === null ? EVENTO.maxPorPedido : Math.min(EVENTO.maxPorPedido, restantes),
      esgotado: restantes === 0,
    });
  } catch (err) {
    res.status(500).json({ erro: "Erro ao carregar o evento.", detalhe: err.message });
  }
});

// Links de venda são criados para usuários existentes pelo administrador.
router.get("/meu-link", exigirLogin, async (req, res) => {
  try {
    const [v] = await query(`SELECT codigo FROM convite_vendedores WHERE usuario_id = $1`, [req.usuario.id]);
    res.json({ link: v ? `${urlFrontend()}/convite?v=${v.codigo}` : null });
  } catch { res.status(500).json({ erro: "Não foi possível carregar o link." }); }
});
router.get("/indicacao/:codigo", async (req, res) => {
  try {
    const [v] = await query(`SELECT u.nome FROM convite_vendedores v JOIN usuarios u ON u.id = v.usuario_id WHERE v.codigo = $1`, [req.params.codigo]);
    if (!v) return res.status(404).json({ erro: "Link de indicação não encontrado." });
    res.json({ nome: v.nome });
  } catch { res.status(500).json({ erro: "Não foi possível conferir a indicação." }); }
});
router.post("/vendedores", exigirAdmin, async (req, res) => {
  try {
    const email = String(req.body?.email || "").trim().toLowerCase();
    if (!emailValido(email)) return res.status(400).json({ erro: "Informe um e-mail cadastrado válido." });
    const [u] = await query(`SELECT id, nome FROM usuarios WHERE lower(email) = $1`, [email]);
    if (!u) return res.status(404).json({ erro: "Usuário não encontrado. O servo precisa ter uma conta no site." });
    const [v] = await query(`INSERT INTO convite_vendedores (usuario_id, codigo) VALUES ($1, $2)
      ON CONFLICT (usuario_id) DO UPDATE SET usuario_id = EXCLUDED.usuario_id RETURNING codigo`, [u.id, crypto.randomBytes(12).toString("hex")]);
    res.json({ nome: u.nome, link: `${urlFrontend()}/convite?v=${v.codigo}` });
  } catch { res.status(500).json({ erro: "Não foi possível criar o link." }); }
});
router.get("/vendedores", exigirPortaria, async (_req, res) => {
  try {
    const ranking = await query(`SELECT u.nome, v.codigo,
      COUNT(c.id) FILTER (WHERE c.status = 'valido' AND p.status = 'pago')::int AS ingressos
      FROM convite_vendedores v JOIN usuarios u ON u.id = v.usuario_id
      LEFT JOIN convite_pedidos p ON p.vendedor_id = v.id
      LEFT JOIN convites c ON c.pedido_id = p.id
      GROUP BY v.id, u.nome, v.codigo ORDER BY ingressos DESC, u.nome ASC`);
    const [semIndicacao] = await query(`SELECT COUNT(c.id)::int AS total FROM convites c JOIN convite_pedidos p ON p.id = c.pedido_id WHERE p.vendedor_id IS NULL AND p.status = 'pago' AND c.status = 'valido'`);
    res.json({ ranking: ranking.map(v => ({ nome: v.nome, ingressos: v.ingressos, link: `${urlFrontend()}/convite?v=${v.codigo}` })), semIndicacao: semIndicacao.total });
  } catch { res.status(500).json({ erro: "Não foi possível carregar as indicações." }); }
});

// Cria o pedido e devolve o link de pagamento (Pix, crédito ou débito no Mercado Pago).
// Não exige conta no app: basta nome, e-mail e WhatsApp.
router.post("/checkout", limitar, async (req, res) => {
  try {
    const nome = String(req.body?.nome ?? "").trim();
    const email = String(req.body?.email ?? "").trim().toLowerCase();
    const telefone = normalizarTelefone(req.body?.telefone);
    const quantidade = Number(req.body?.quantidade ?? 1);
    const tipo = req.body?.tipo ?? "individual";
    if (!["individual", "combo4"].includes(tipo)) return res.status(400).json({ erro: "Modalidade inválida." });
    if (tipo === "combo4" && quantidade % EVENTO.pessoasCombo !== 0) {
      return res.status(400).json({ erro: "No combo os ingressos vêm de quatro em quatro." });
    }

    if (nome.length < 3) return res.status(400).json({ erro: "Informe seu nome completo." });
    if (!emailValido(email)) return res.status(400).json({ erro: "Informe um e-mail válido." });
    if (!telefone) return res.status(400).json({ erro: "Informe seu WhatsApp com DDD (ex.: 11 91234-5678)." });
    if (!Number.isInteger(quantidade) || quantidade < 1 || quantidade > EVENTO.maxPorPedido) {
      return res.status(400).json({ erro: `Escolha de 1 a ${EVENTO.maxPorPedido} convites.` });
    }
    if (EVENTO.limiteTotal && (await convitesReservados()) + quantidade > EVENTO.limiteTotal) {
      return res.status(409).json({ erro: "Os convites acabaram ou não há essa quantidade disponível." });
    }

    const codigoVendedor = String(req.body?.vendedor ?? "").trim();
    let vendedorId = null;
    if (codigoVendedor) {
      if (!/^[a-f0-9]{24}$/.test(codigoVendedor)) return res.status(400).json({ erro: "Link de indicação inválido." });
      const [vendedor] = await query(`SELECT id FROM convite_vendedores WHERE codigo = $1`, [codigoVendedor]);
      if (!vendedor) return res.status(400).json({ erro: "Link de indicação não encontrado." });
      vendedorId = vendedor.id;
    }
    const pedido = await criarPedido({ nome, email, telefone, quantidade, tipo, vendedorId });
    const preferencia = await criarPreferencia({
      titulo: `${tipo === "combo4" ? "Combo 4 ingressos" : "Convite"} — ${EVENTO.nome}${quantidade > 1 ? ` (${quantidade}x)` : ""}`,
      precoCentavos: pedido.valor_centavos,
      email,
      urlFrontend: urlFrontend(),
      urlBackend: urlBackend(),
      referenciaExterna: refPedido(pedido.id),
      retorno: {
        success: `${urlFrontend()}/convite/${pedido.token}?retorno=ok`,
        failure: `${urlFrontend()}/convite/${pedido.token}?retorno=falhou`,
        pending: `${urlFrontend()}/convite/${pedido.token}?retorno=pendente`,
      },
    });
    res.json({ initPoint: preferencia.init_point, token: pedido.token });
  } catch (err) {
    console.error("Erro ao criar pedido de convite:", err);
    res.status(500).json({ erro: "Erro ao iniciar o pagamento.", detalhe: err.message });
  }
});

// Página do convite: quem tem o link (token secreto) vê status e QR Codes.
// Se ainda está pendente, confere na hora com o Mercado Pago (sem esperar o webhook).
router.get("/pedido/:token", async (req, res) => {
  try {
    let [pedido] = await query(`SELECT * FROM convite_pedidos WHERE token = $1`, [req.params.token]);
    if (!pedido) return res.status(404).json({ erro: "Convite não encontrado." });

    if (pedido.status === "pendente" && pedido.origem === "mercadopago") {
      try {
        for (const pg of await buscarPagamentosPorReferencia(refPedido(pedido.id))) {
          await processarPagamentoConvite(pg);
        }
        [pedido] = await query(`SELECT * FROM convite_pedidos WHERE token = $1`, [req.params.token]);
      } catch (e) {
        console.error("Erro ao conferir pagamento do convite:", e.message);
      }
    }

    const convites = pedido.status === "pendente" ? [] : await convitesDoPedido(pedido.id);
    res.json({
      status: pedido.status,
      nome: pedido.nome,
      quantidade: pedido.quantidade,
      valorCentavos: pedido.valor_centavos,
      tipo: pedido.tipo,
      evento: { nome: EVENTO.nome, data: EVENTO.data, local: EVENTO.local },
      emailEnviado: Boolean(pedido.email_enviado_em),
      convites: convites.map((c) => ({ numero: c.id, codigo: c.codigo, nome: c.nome, status: c.status, usado: Boolean(c.usado_em) })),
    });
  } catch (err) {
    res.status(500).json({ erro: "Erro ao carregar o convite.", detalhe: err.message });
  }
});

// Imagem PNG do QR Code (usada no e-mail). O QR contém só o código.
router.get("/qr/:codigo.png", async (req, res) => {
  try {
    const codigo = normalizarCodigo(req.params.codigo);
    const [convite] = await query(`SELECT 1 FROM convites WHERE codigo = $1`, [codigo]);
    if (!convite) return res.sendStatus(404);
    const png = await QRCode.toBuffer(codigo, { width: 440, margin: 2, errorCorrectionLevel: "M" });
    res.set({ "Content-Type": "image/png", "Cache-Control": "public, max-age=86400" });
    res.send(png);
  } catch (err) {
    res.sendStatus(500);
  }
});

// ---- Portaria (quem foi liberado em Administração → usuário → "Conferir ingresso") ----

// Lê um QR Code: marca como usado na primeira vez; da segunda em diante avisa que já foi usado.
router.post("/validar", exigirPortaria, async (req, res) => {
  try {
    const [admin] = await query(`SELECT nome FROM usuarios WHERE id = $1`, [req.usuario.id]);
    res.json(await validarConvite(req.body?.codigo, admin?.nome ?? "portaria"));
  } catch (err) {
    res.status(500).json({ erro: "Erro ao validar o convite.", detalhe: err.message });
  }
});

// Números da portaria e lista de convites (com busca por nome, e-mail, telefone ou código).
router.get("/painel", exigirPortaria, async (req, res) => {
  try {
    const [totais] = await query(`
      SELECT
        COUNT(*) FILTER (WHERE c.status = 'valido')::int AS vendidos,
        COUNT(*) FILTER (WHERE c.status = 'valido' AND c.usado_em IS NOT NULL)::int AS entraram,
        COUNT(*) FILTER (WHERE c.status = 'cancelado')::int AS cancelados
      FROM convites c`);
    // Ingressos manuais podem ser cortesias ou Pix direto, portanto não
    // representam receita confirmada pelo checkout.
    const [receita] = await query(`
      SELECT
        COUNT(*) FILTER (WHERE p.origem = 'mercadopago' AND p.tipo = 'individual')::int AS individuais,
        COUNT(*) FILTER (WHERE p.origem = 'mercadopago' AND p.tipo = 'combo4')::int AS combo,
        COUNT(*) FILTER (WHERE p.origem <> 'mercadopago')::int AS manuais
      FROM convites c JOIN convite_pedidos p ON p.id = c.pedido_id
      WHERE c.status = 'valido' AND p.status = 'pago'`);
    const receitaEstimada = {
      individuais: receita.individuais, combo: receita.combo, manuais: receita.manuais,
      totalCentavos: receita.individuais * 1470 + receita.combo * 950,
    };
    const [pendentes] = await query(
      `SELECT COUNT(*)::int AS n FROM convite_pedidos WHERE status = 'pendente' AND criado_em > now() - interval '2 days'`
    );
    const q = String(req.query.q ?? "").trim();
    const lista = await query(
      `SELECT c.id, c.codigo, c.nome, c.status, c.usado_em, c.usado_por, p.email, p.telefone, p.origem, p.token, p.tipo, p.email_enviado_em
       FROM convites c JOIN convite_pedidos p ON p.id = c.pedido_id
       WHERE $1 = '' OR c.nome ILIKE '%' || $1 || '%' OR p.email ILIKE '%' || $1 || '%'
          OR p.telefone LIKE '%' || regexp_replace($1, '\\D', '', 'g') || '%' AND regexp_replace($1, '\\D', '', 'g') <> ''
          OR c.codigo = upper(regexp_replace($1, '[^A-Za-z0-9]', '', 'g'))
          OR c.id::text = $1
       ORDER BY c.criado_em DESC LIMIT 200`,
      [q]
    );
    res.json({ ...totais, pendentes: pendentes.n, preco: EVENTO.precoCentavos, receitaEstimada, lista });
  } catch (err) {
    res.status(500).json({ erro: "Erro ao carregar o painel.", detalhe: err.message });
  }
});

// Emite convites sem passar pelo Mercado Pago (cortesia, ou quem pagou o Pix direto pra você).
router.post("/emitir", exigirAdmin, async (req, res) => {
  try {
    const nome = String(req.body?.nome ?? "").trim();
    const email = String(req.body?.email ?? "").trim().toLowerCase();
    const telefone = req.body?.telefone ? normalizarTelefone(req.body.telefone) : null;
    const quantidade = Number(req.body?.quantidade ?? 1);
    if (nome.length < 2) return res.status(400).json({ erro: "Informe o nome." });
    if (email && !emailValido(email)) return res.status(400).json({ erro: "E-mail inválido." });
    if (req.body?.telefone && !telefone) return res.status(400).json({ erro: "Telefone inválido." });
    if (!Number.isInteger(quantidade) || quantidade < 1 || quantidade > 20) {
      return res.status(400).json({ erro: "Escolha de 1 a 20 convites." });
    }
    const pedido = await criarPedido({ nome, email, telefone, quantidade, origem: "manual" });
    await aprovarPedido(pedido.id);
    res.status(201).json({ ok: true, link: `${urlFrontend()}/convite/${pedido.token}`, token: pedido.token });
  } catch (err) {
    res.status(500).json({ erro: "Erro ao emitir o convite.", detalhe: err.message });
  }
});

// Reenvia o e-mail do convite (quando a pessoa diz que não recebeu).
router.post("/pedido/:token/reenviar", exigirAdmin, async (req, res) => {
  try {
    const [pedido] = await query(`SELECT id, status FROM convite_pedidos WHERE token = $1`, [req.params.token]);
    if (!pedido || pedido.status !== "pago") return res.status(404).json({ erro: "Pedido pago não encontrado." });
    res.json(await enviarConvitePorEmail(pedido.id));
  } catch (err) {
    res.status(500).json({ erro: "Erro ao reenviar.", detalhe: err.message });
  }
});

export default router;
