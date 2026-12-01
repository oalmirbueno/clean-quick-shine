import { EMPRESA } from "@/lib/empresa";
import { useGeocode } from "@/hooks/useGeocode";
import { useState, useEffect } from "react";
import { useNavigate, useLocation } from "react-router-dom";
import { motion, AnimatePresence } from "framer-motion";
import { PageTransition } from "@/components/ui/PageTransition";
import { PrimaryButton } from "@/components/ui/PrimaryButton";
import { Search, UserCheck, AlertCircle, MapPin, X } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";

interface MatchingState {
  serviceId: string;
  date: string;
  time: string;
  addressId: string;
}

const messages = [
  "Buscando diaristas na sua região",
  "Conferindo quem atende o seu bairro",
  "Separando as verificadas",
  "Quase lá",
];

export default function ClientMatching() {
  const navigate = useNavigate();
  const location = useLocation();
  const state = location.state as MatchingState | null;

  const [status, setStatus] = useState<"searching" | "found" | "not_found">(
    "searching",
  );
  const { forwardGeocode } = useGeocode();
  const [qtdDiaristas, setQtdDiaristas] = useState(0);
  const [progress, setProgress] = useState(0);
  const [reason, setReason] = useState<string>("");
  const [msgIdx, setMsgIdx] = useState(0);

  useEffect(() => {
    if (!state?.serviceId || !state?.addressId) {
      navigate("/client/home");
      return;
    }
    searchPro();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (status !== "searching") return;
    const interval = setInterval(() => {
      setProgress((p) => Math.min(p + 2, 90));
    }, 100);
    return () => clearInterval(interval);
  }, [status]);

  useEffect(() => {
    if (status !== "searching") return;
    const rotate = setInterval(() => {
      setMsgIdx((i) => (i + 1) % messages.length);
    }, 1400);
    return () => clearInterval(rotate);
  }, [status]);

  const registrarSemDiarista = async (motivo: string, cidade?: string | null, uf?: string | null) => {
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) return;
      await supabase.from("pedidos_sem_diarista" as never).insert({
        user_id: user.id,
        address_id: state!.addressId,
        city: cidade ?? null,
        state: uf ?? null,
        motivo,
      } as never);
    } catch (e) {
      console.warn("[matching] registro sem diarista:", e);
    }
  };

  const searchPro = async () => {
    try {
      const { data: address, error: addrErr } = await supabase
        .from("addresses")
        .select("id, lat, lng, zone_id, city, state, street, number, zip_code")
        .eq("id", state!.addressId)
        .maybeSingle();

      // Endereço antigo, salvo sem ponto no mapa: tenta localizar agora e
      // grava (o banco atribui a zona sozinho) antes de desistir.
      if (address && (address.lat == null || address.lng == null)) {
        const cidade = (address.city || "").trim();
        const geo =
          (await forwardGeocode(`${address.street}, ${address.number}, ${cidade}, ${address.state}`)) ??
          (await forwardGeocode(`${address.zip_code}, ${cidade}, Brasil`));
        if (geo) {
          const { data: corrigido } = await supabase
            .from("addresses")
            .update({ lat: geo.lat, lng: geo.lng, city: cidade })
            .eq("id", address.id)
            .select("lat, lng, zone_id")
            .maybeSingle();
          if (corrigido) Object.assign(address, corrigido);
        }
      }

      // O localizador não achou a rua, mas a cidade é atendida: usa o centro
      // da praça para o pedido seguir (o endereço escrito continua o mesmo).
      if (address && (address.lat == null || address.lng == null)) {
        const cidade = (address.city || "").trim().toLowerCase();
        const { data: pracasAtivas } = await supabase
          .from("zones")
          .select("name, center_lat, center_lng")
          .eq("active", true);
        const praca = (pracasAtivas || []).find(
          (z) => (z.name || "").trim().toLowerCase() === cidade && z.center_lat != null && z.center_lng != null,
        );
        if (praca) {
          const { data: corrigido } = await supabase
            .from("addresses")
            .update({ lat: praca.center_lat, lng: praca.center_lng })
            .eq("id", address.id)
            .select("lat, lng, zone_id")
            .maybeSingle();
          Object.assign(address, corrigido ?? { lat: praca.center_lat, lng: praca.center_lng });
        }
      }

      if (addrErr || !address) {
        setReason("Endereço inválido.");
        setProgress(100);
        setTimeout(() => setStatus("not_found"), 400);
        return;
      }

      if (address.lat == null || address.lng == null) {
        void registrarSemDiarista("endereco_sem_coordenada", address.city, address.state);
        setReason(
          "Não conseguimos localizar este endereço. Abra o endereço, confira rua, número e cidade e marque o ponto no mapa.",
        );
        setProgress(100);
        setTimeout(() => setStatus("not_found"), 400);
        return;
      }

      // Fora das praças ativas (hoje só Brusque): avisa com clareza e guarda o interesse.
      const { data: pracas } = await supabase
        .from("zones")
        .select("center_lat, center_lng, radius_km")
        .eq("active", true);
      const dentro = (pracas || []).some((z) => {
        if (z.center_lat == null || z.center_lng == null) return false;
        const rad = Math.PI / 180;
        const dLat = (Number(address.lat) - Number(z.center_lat)) * rad;
        const dLng = (Number(address.lng) - Number(z.center_lng)) * rad;
        const h =
          Math.sin(dLat / 2) ** 2 +
          Math.cos(Number(z.center_lat) * rad) * Math.cos(Number(address.lat) * rad) * Math.sin(dLng / 2) ** 2;
        const km = 6371 * 2 * Math.asin(Math.sqrt(h));
        return km <= Number(z.radius_km || 15) + 5; // 5 km de folga na borda
      });
      if (pracas && pracas.length > 0 && !dentro) {
        const cidade = (address.city || "").trim();
        void registrarSemDiarista("fora_da_area", cidade, address.state);
        setReason(
          `Por enquanto o Já Limpo atende só em ${EMPRESA.cidade}. Guardamos o seu interesse em ${cidade}/${address.state} e avisaremos quando chegarmos aí.`,
        );
        setProgress(100);
        setTimeout(() => setStatus("not_found"), 400);
        return;
      }

      const {
        data: { user },
      } = await supabase.auth.getUser();

      const { data: pros, error: rpcErr } = await supabase.rpc(
        "find_matching_pros",
        {
          p_lat: Number(address.lat),
          p_lng: Number(address.lng),
          p_zone_id: address.zone_id,
          p_max_km: 15,
          p_limit: 10,
          p_exclude_client: user?.id ?? null,
        },
      );

      if (rpcErr) {
        setReason("Falha ao buscar profissionais.");
        setProgress(100);
        setTimeout(() => setStatus("not_found"), 400);
        return;
      }

      const candidates = (pros as any[]) || [];

      if (candidates.length === 0) {
        void registrarSemDiarista("sem_diarista_no_raio", address.city, address.state);
        const cidade = (address.city || "").trim();
        const naPraca = cidade.toLowerCase() === EMPRESA.cidade.split("/")[0].toLowerCase();
        setReason(
          naPraca
            ? `Ainda não temos diarista aprovada em ${cidade}/${address.state}. Fale com a gente pelo suporte que resolvemos.`
            : `Por enquanto o Já Limpo atende só em ${EMPRESA.cidade}. Guardamos o seu interesse em ${cidade}/${address.state} e avisaremos quando chegarmos aí.`,
        );
        setProgress(100);
        setTimeout(() => setStatus("not_found"), 400);
        return;
      }

      setProgress(100);
      setQtdDiaristas(candidates.length);
      setTimeout(() => setStatus("found"), 400);
    } catch (error) {
      setReason("Erro inesperado. Tente novamente.");
      setProgress(100);
      setTimeout(() => setStatus("not_found"), 400);
    }
  };

  return (
    <PageTransition>
      <div className="h-full bg-background flex flex-col relative overflow-hidden safe-top safe-bottom">
        {/* Cancel button top-right when searching */}
        {status === "searching" && (
          <button
            onClick={() => navigate("/client/home")}
            className="absolute top-4 right-4 z-20 w-10 h-10 rounded-full bg-card border border-border/60 flex items-center justify-center text-muted-foreground hover:text-foreground transition-colors shadow-sm"
            style={{ top: "max(var(--safe-area-inset-top, env(safe-area-inset-top, 0px)), 16px)" }}
            aria-label="Cancelar busca"
          >
            <X className="w-5 h-5" />
          </button>
        )}

        <div className="flex-1 flex flex-col items-center justify-center p-6">
          {status === "searching" && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              className="text-center w-full max-w-sm"
            >
              {/* Concentric pulse */}
              <div className="relative w-40 h-40 mx-auto mb-8">
                {[0, 1, 2].map((i) => (
                  <motion.div
                    key={i}
                    className="absolute inset-0 rounded-full border-2 border-primary/40"
                    initial={{ scale: 0.4, opacity: 0.6 }}
                    animate={{ scale: 1.6, opacity: 0 }}
                    transition={{
                      duration: 2.4,
                      repeat: Infinity,
                      delay: i * 0.8,
                      ease: "easeOut",
                    }}
                  />
                ))}
                <div className="absolute inset-0 flex items-center justify-center">
                  <motion.div
                    animate={{ scale: [1, 1.05, 1] }}
                    transition={{ duration: 1.6, repeat: Infinity }}
                    className="w-20 h-20 rounded-full bg-primary flex items-center justify-center shadow-lg"
                    style={{
                      boxShadow:
                        "0 12px 40px -8px hsl(var(--primary) / 0.5)",
                    }}
                  >
                    <Search
                      className="w-8 h-8 text-primary-foreground"
                      strokeWidth={2.5}
                    />
                  </motion.div>
                </div>
              </div>

              <AnimatePresence mode="wait">
                <motion.h1
                  key={msgIdx}
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -8 }}
                  transition={{ duration: 0.3 }}
                  className="text-[20px] font-semibold text-foreground mb-2 leading-tight"
                >
                  {messages[msgIdx]}
                </motion.h1>
              </AnimatePresence>

              <p className="text-[13px] text-muted-foreground mb-8">
                Profissionais verificadas na sua região
              </p>

              <div className="w-56 mx-auto">
                <div className="h-1.5 bg-accent rounded-full overflow-hidden">
                  <motion.div
                    className="h-full bg-primary rounded-full"
                    initial={{ width: 0 }}
                    animate={{ width: `${progress}%` }}
                    transition={{ duration: 0.2 }}
                  />
                </div>
                <p className="text-[11px] text-muted-foreground mt-2">
                  {progress}%
                </p>
              </div>
            </motion.div>
          )}

          {status === "found" && (
            <motion.div
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.4 }}
              className="w-full max-w-sm"
            >
              <div className="text-center mb-6">
                <motion.div
                  initial={{ scale: 0.6 }}
                  animate={{ scale: 1 }}
                  transition={{ type: "spring", stiffness: 260, damping: 18 }}
                  className="w-16 h-16 rounded-2xl bg-primary/15 border border-primary/25 flex items-center justify-center mx-auto mb-4"
                >
                  <UserCheck className="w-8 h-8 text-primary" strokeWidth={2.2} />
                </motion.div>
                <h1 className="text-[20px] font-semibold text-foreground leading-tight">
                  Temos diaristas para você
                </h1>
                <p className="text-[13px] text-muted-foreground mt-1">
                  {qtdDiaristas === 1
                    ? "1 diarista verificada atende a sua região"
                    : `${qtdDiaristas} diaristas verificadas atendem a sua região`}
                </p>
              </div>

              <div className="rounded-3xl border border-border/60 bg-card p-5 mb-6 shadow-sm space-y-3 text-[13px] text-muted-foreground leading-relaxed">
                <p className="flex gap-2">
                  <MapPin className="w-4 h-4 text-primary shrink-0 mt-0.5" />
                  Depois do pagamento, avisamos todas na hora.
                </p>
                <p className="flex gap-2">
                  <UserCheck className="w-4 h-4 text-primary shrink-0 mt-0.5" />
                  A primeira que aceitar fica com o seu pedido, e você recebe o nome dela no app.
                </p>
              </div>

              <PrimaryButton
                fullWidth
                onClick={() => navigate("/client/offer", { state: { ...state } })}
              >
                Ver valor e continuar
              </PrimaryButton>
            </motion.div>
          )}

          {status === "not_found" && (
            <motion.div
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              className="text-center w-full max-w-sm"
            >
              <div className="w-16 h-16 rounded-2xl bg-destructive/10 border border-destructive/20 flex items-center justify-center mx-auto mb-4">
                <AlertCircle
                  className="w-8 h-8 text-destructive"
                  strokeWidth={2}
                />
              </div>
              <h1 className="text-[20px] font-semibold text-foreground mb-2 leading-tight">
                Não deu para seguir com o pedido
              </h1>
              <p className="text-[13px] text-muted-foreground mb-8 leading-relaxed">
                {reason ||
                  "Tente outro horário ou verifique se seu endereço tem localização exata."}
              </p>

              <div className="space-y-2.5">
                <PrimaryButton
                  fullWidth
                  onClick={() =>
                    navigate("/client/schedule", {
                      state: { serviceId: state?.serviceId },
                    })
                  }
                >
                  Escolher outro horário
                </PrimaryButton>
                <PrimaryButton
                  fullWidth
                  variant="outline"
                  onClick={() => navigate("/client/home")}
                >
                  Voltar ao início
                </PrimaryButton>
              </div>
            </motion.div>
          )}
        </div>
      </div>
    </PageTransition>
  );
}
