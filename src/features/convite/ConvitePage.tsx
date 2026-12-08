import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { PageHeader } from "../../components/ui/PageHeader";
import { ShareButton } from "../../components/ui/ShareButton";
import { apiFetch } from "../../lib/api";
import { useAuth } from "../../lib/auth/AuthContext";
import { mascaraTelefone, telefoneValido } from "../../lib/telefone";
import styles from "./Convite.module.css";

export type InfoEvento = {
  nome: string;
  data: string;
  local: string;
  descricao: string;
  precoCentavos: number;
  precoComboCentavos?: number;
  maxPorPedido: number;
  esgotado: boolean;
};

export const reais = (centavos: number) => `R$ ${(centavos / 100).toFixed(2).replace(".", ",")}`;

const CHAVE_PEDIDO = "adonai_convite_token";

export function ConvitePage() {
  const { podeConferir } = useAuth();
  const [info, setInfo] = useState<InfoEvento | null>(null);
  const [nome, setNome] = useState("");
  const [email, setEmail] = useState("");
  const [telefone, setTelefone] = useState("");
  const [quantidade, setQuantidade] = useState(1);
  const [tipo, setTipo] = useState<"individual" | "combo4">("individual");
  const [erro, setErro] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);
  const [vendedor, setVendedor] = useState("");
  const [nomeVendedor, setNomeVendedor] = useState("");
  const [indicacaoPendente, setIndicacaoPendente] = useState(() => Boolean(new URLSearchParams(window.location.search).get("v")));
  const [indicacaoInvalida, setIndicacaoInvalida] = useState(false);

  let pedidoAnterior: string | null = null;
  try {
    pedidoAnterior = localStorage.getItem(CHAVE_PEDIDO);
  } catch {
    /* sem armazenamento */
  }

  useEffect(() => {
    const codigo = new URLSearchParams(window.location.search).get("v") || "";
    if (!codigo) return;
    apiFetch<{ nome: string }>(`/convites/indicacao/${encodeURIComponent(codigo)}`)
      .then((v) => { setVendedor(codigo); setNomeVendedor(v.nome); })
      .catch(() => { setIndicacaoInvalida(true); setErro("Não foi possível verificar a indicação. Confira a conexão ou peça um novo link ao servo."); })
      .finally(() => setIndicacaoPendente(false));
  }, []);

  useEffect(() => {
    apiFetch<InfoEvento>("/convites/info")
      .then(setInfo)
      .catch((e) => setErro(e instanceof Error ? e.message : "Erro ao carregar o evento."));
  }, []);

  async function pagar(e: React.FormEvent) {
    e.preventDefault();
    setErro(null);
    if (indicacaoPendente || indicacaoInvalida) return setErro("Não foi possível verificar o link de indicação. Confira a conexão ou peça um novo link ao servo.");
    if (nome.trim().length < 3) return setErro("Informe seu nome completo.");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) return setErro("Informe um e-mail válido.");
    if (!telefoneValido(telefone)) return setErro("Informe seu WhatsApp com DDD, por exemplo: (11) 91234-5678.");
    setEnviando(true);
    try {
      const r = await apiFetch<{ initPoint: string; token: string }>("/convites/checkout", {
        method: "POST",
        body: JSON.stringify({ nome, email, telefone, quantidade, tipo, vendedor }),
      });
      try {
        localStorage.setItem(CHAVE_PEDIDO, r.token);
      } catch {
        /* sem armazenamento */
      }
      window.location.href = r.initPoint;
    } catch (err) {
      setErro(err instanceof Error ? err.message : "Erro ao iniciar o pagamento.");
      setEnviando(false);
    }
  }

  const max = info?.maxPorPedido ?? 1;
  const precoCombo = info?.precoComboCentavos ?? 4000;
  const combos = Math.max(1, Math.floor(quantidade / 4));
  const maxCombos = Math.floor(max / 4);
  const total = tipo === "combo4" ? combos * precoCombo : (info?.precoCentavos ?? 0) * quantidade;

  return (
    <div>
      <PageHeader
        eyebrow="Convite"
        title="Comprar convite"
        lead="Ingresso individual por R$ 15 ou combo de 4 pessoas por R$ 10 cada."
      />

      {podeConferir && (
        <Link to="/convite/conferir" className={styles.conferir}>
          📷 Conferir ingresso (portaria)
        </Link>
      )}

      <img
        src="/evento/que-nasca-em-nos-cartaz.jpg"
        alt="Que Nasça em Nós, Luau Especial de Natal, 20 de dezembro às 16h30, Praça Antônio Naldi, 6, Quiririm."
        className={styles.arte}
      />

      <div style={{ marginBottom: 16 }}>
        <ShareButton
          url={`${window.location.origin}/convite`}
          titulo="Que Nasça em Nós · Luau Especial de Natal"
          texto="Que Nasça em Nós, Luau Especial de Natal da Missão Adonai. Domingo, 20/12, às 16h30, Praça Antônio Naldi, 6, Quiririm. Teatro de Natal e show acústico com a banda Sacrare. Compre seu convite:"
        >
          Compartilhar este convite
        </ShareButton>
      </div>

      {nomeVendedor && <p className={styles.aviso}>Indicação de {nomeVendedor}</p>}

      {info && (
        <div className={styles.evento}>
          <p className="eyebrow">Evento</p>
          <h2 className={styles.eventoNome}>{info.nome}</h2>
          <p className={styles.eventoLinha}>📅 {info.data}</p>
          <p className={styles.eventoLinha}>📍 {info.local}</p>
          {info.descricao && <p className={styles.eventoDesc}>{info.descricao}</p>}
        </div>
      )}

      <div className={styles.aviso}>
        <p><strong>Idade:</strong> crianças a partir de 6 anos pagam ingresso.</p>
        <p><strong>Combo de 4 pessoas:</strong> R$ 10 por pessoa. Quem puder pode levar 1 kg de alimento não perecível para doação.</p>
      </div>

      {pedidoAnterior && (
        <Link to={`/convite/${pedidoAnterior}`} className={styles.secundario} style={{ marginTop: 0, marginBottom: 16 }}>
          Já comprei: ver meu convite
        </Link>
      )}

      {info?.esgotado ? (
        <p className={styles.aviso}>Os convites acabaram. Obrigado pelo carinho!</p>
      ) : (
        <form onSubmit={pagar}>
          {erro && <p className={styles.erro}>{erro}</p>}
          <div className={styles.campo}>
            <label htmlFor="c-nome">Nome completo</label>
            <input id="c-nome" required autoComplete="name" value={nome} onChange={(e) => setNome(e.target.value)} />
          </div>
          <div className={styles.campo}>
            <label htmlFor="c-email">E-mail</label>
            <input
              id="c-email"
              type="email"
              required
              autoComplete="email"
              autoCapitalize="none"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>
          <div className={styles.campo}>
            <label htmlFor="c-tel">WhatsApp</label>
            <input
              id="c-tel"
              type="tel"
              inputMode="tel"
              required
              autoComplete="tel"
              placeholder="(11) 91234-5678"
              value={telefone}
              onChange={(e) => setTelefone(mascaraTelefone(e.target.value))}
            />
          </div>

          <fieldset className={styles.modalidades}>
            <legend>Escolha a modalidade</legend>
            <label><input type="radio" name="tipo" checked={tipo === "individual"} onChange={() => { setTipo("individual"); setQuantidade(1); }} /> Individual · {reais(info?.precoCentavos ?? 1500)} por pessoa</label>
            <label><input type="radio" name="tipo" disabled={max < 4} checked={tipo === "combo4"} onChange={() => { setTipo("combo4"); setQuantidade(4); }} /> Combo de 4 pessoas · {reais(precoCombo)} (R$ 10 cada)</label>
            {max < 4 && <p>O combo precisa de quatro ingressos disponíveis.</p>}
            {tipo === "combo4" && <p>Quem puder pode levar 1 kg de alimento não perecível por pessoa no dia do evento. A doação é voluntária e não impede a entrada.</p>}
          </fieldset>

          {tipo === "individual" && <div className={styles.campo}>
            <label>Quantos convites você quer? (até {max})</label>
            <div className={styles.qtd}>
              <button type="button" className={styles.qtdBotao} disabled={quantidade <= 1} onClick={() => setQuantidade(quantidade - 1)} aria-label="Menos um">
                −
              </button>
              <input
                className={styles.qtdNum}
                type="number"
                inputMode="numeric"
                min={1}
                max={max}
                aria-label="Quantidade de convites"
                value={quantidade}
                onChange={(e) => {
                  const n = Math.floor(Number(e.target.value));
                  if (Number.isFinite(n)) setQuantidade(Math.min(max, Math.max(1, n)));
                }}
              />
              <button type="button" className={styles.qtdBotao} disabled={quantidade >= max} onClick={() => setQuantidade(quantidade + 1)} aria-label="Mais um">
                +
              </button>
            </div>
          </div>

          }
          {tipo === "combo4" && (
            <div className={styles.campo}>
              <label>Quantos combos? ({quantidade} pessoas)</label>
              <div className={styles.qtd}>
                <button type="button" className={styles.qtdBotao} disabled={combos <= 1} onClick={() => setQuantidade(quantidade - 4)} aria-label="Menos um combo">
                  −
                </button>
                <span className={styles.qtdNum}>{combos}</span>
                <button type="button" className={styles.qtdBotao} disabled={combos >= maxCombos} onClick={() => setQuantidade(quantidade + 4)} aria-label="Mais um combo">
                  +
                </button>
              </div>
            </div>
          )}

          <div className={styles.total}>
            <span>Total</span>
            <span className={styles.totalValor}>{reais(total)}</span>
          </div>

          <button className={styles.enviar} type="submit" disabled={enviando || !info || indicacaoPendente || indicacaoInvalida}>
            {enviando ? "Abrindo pagamento…" : "Pagar com Pix, crédito ou débito"}
          </button>
          <p className={styles.nota}>
            O pagamento é feito no Mercado Pago. Assim que for aprovado, os QR Codes aparecem na tela; guarde o link para acessá-los novamente. O envio por e-mail depende da configuração do serviço.
            Cada QR Code vale uma única entrada.
          </p>
        </form>
      )}
    </div>
  );
}
