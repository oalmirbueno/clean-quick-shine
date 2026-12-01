import { useMemo, useState, useEffect } from "react";
import { useNavigate, useLocation, useSearchParams } from "react-router-dom";
import { PrimaryButton } from "@/components/ui/PrimaryButton";
import { TimelineStepper } from "@/components/ui/TimelineStepper";
import { MapView } from "@/components/ui/MapView";
import { ChevronLeft, MessageCircle, HelpCircle, X, Loader2, MapPin, Clock, Calendar, Check } from "lucide-react";
import { useOrder } from "@/hooks/useOrders";
import { useOrderRealtime } from "@/hooks/useOrderRealtime";
import { supabase } from "@/integrations/supabase/client";

const statusToStep: Record<string, number> = {
  scheduled: 0,
  matching: 0,
  confirmed: 0,
  en_route: 1,
  in_progress: 2,
  completed: 3,
  rated: 4,
  paid_out: 4,
};

export default function ClientOrderTracking() {
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const orderId = location.state?.orderId || searchParams.get("orderId");

  const { data: order, isLoading } = useOrder(orderId);
  useOrderRealtime(orderId);

  const [proLocation, setProLocation] = useState<{ lat: number; lng: number } | null>(null);

  // Wave 2: Realtime tracking — subscribe to pro_locations for this order
  useEffect(() => {
    if (!orderId) return;
    const activeStatuses = ["confirmed", "en_route", "in_progress"];
    if (!order?.status || !activeStatuses.includes(order.status)) return;

    let cancelled = false;

    // Initial fetch: latest location for this order
    (async () => {
      const { data } = await supabase
        .from("pro_locations")
        .select("lat, lng")
        .eq("order_id", orderId)
        .order("recorded_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (!cancelled && data?.lat && data?.lng) {
        setProLocation({ lat: Number(data.lat), lng: Number(data.lng) });
      }
    })();

    // Realtime subscription for new GPS samples
    const channel = supabase
      .channel(`pro-locations-${orderId}`)
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "pro_locations",
          filter: `order_id=eq.${orderId}`,
        },
        (payload) => {
          const row = payload.new as { lat: number; lng: number };
          if (row?.lat && row?.lng) {
            setProLocation({ lat: Number(row.lat), lng: Number(row.lng) });
          }
        }
      )
      .subscribe();

    return () => {
      cancelled = true;
      supabase.removeChannel(channel);
    };
  }, [orderId, order?.status]);

  const timelineSteps = useMemo(() => {
    const formatTime = (status: string) => {
      if (!order) return "—";
      if (status === "completed" && order.completed_at) {
        return new Date(order.completed_at).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
      }
      if (status === "confirmed" && order.created_at) {
        return new Date(order.created_at).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
      }
      return "—";
    };

    return [
      { id: "confirmed", label: "Confirmado", time: formatTime("confirmed") },
      { id: "en_route", label: "Profissional a caminho", time: "—" },
      { id: "in_progress", label: "Em andamento", time: "—" },
      { id: "completed", label: "Concluído", time: formatTime("completed") },
      { id: "rated", label: "Avaliado", time: "—" },
    ];
  }, [order]);

  const currentStep = useMemo(() => {
    if (!order?.status) return 0;
    return statusToStep[order.status] ?? 0;
  }, [order?.status]);

  const addressLat = order?.address?.lat ? Number(order.address.lat) : null;
  const addressLng = order?.address?.lng ? Number(order.address.lng) : null;
  const hasMapCoords = addressLat !== null && addressLng !== null;

  const mapMarkers = useMemo(() => {
    const m: { lat: number; lng: number; color: "green" | "blue"; label: string }[] = [];
    if (hasMapCoords) {
      m.push({ lat: addressLat!, lng: addressLng!, color: "green", label: "Local do serviço" });
    }
    if (proLocation && (order?.status === "en_route" || order?.status === "in_progress")) {
      m.push({ lat: proLocation.lat, lng: proLocation.lng, color: "blue", label: order?.pro_profile?.full_name || "Profissional" });
    }
    return m;
  }, [hasMapCoords, addressLat, addressLng, proLocation, order?.status, order?.pro_profile?.full_name]);

  const mapCenter = useMemo(() => {
    if (proLocation && order?.status === "en_route") return proLocation;
    if (hasMapCoords) return { lat: addressLat!, lng: addressLng! };
    return { lat: -25.4284, lng: -49.2733 };
  }, [proLocation, order?.status, hasMapCoords, addressLat, addressLng]);

  const handleComplete = () => {
    if (order) navigate("/client/rating", { state: { orderId: order.id } });
  };

  if (isLoading) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <Loader2 className="w-8 h-8 animate-spin text-primary" />
      </div>
    );
  }

  if (!order) {
    return (
      <div className="min-h-screen bg-background flex flex-col">
        <header className="bg-card border-b border-border p-4">
          <div className="flex items-center gap-3">
            <button onClick={() => navigate("/client/orders")} className="w-10 h-10 rounded-full flex items-center justify-center hover:bg-accent transition-colors">
              <ChevronLeft className="w-6 h-6 text-foreground" />
            </button>
            <h1 className="text-lg font-semibold text-foreground">Pedido não encontrado</h1>
          </div>
        </header>
        <main className="flex-1 flex items-center justify-center p-4">
          <p className="text-muted-foreground">Não foi possível carregar o pedido.</p>
        </main>
      </div>
    );
  }

  const proAvatar = order.pro_profile?.avatar_url || `https://api.dicebear.com/7.x/avataaars/svg?seed=${order.pro_id}`;
  const proName = order.pro_profile?.full_name || "Profissional";
  const serviceName = order.service?.name || "Serviço";

  const statusLabel = (() => {
    switch (order.status) {
      case "scheduled":
      case "matching": return "Pagamento confirmado · avisando as diaristas";
      case "confirmed": return "Diarista confirmada";
      case "en_route": return "Profissional a caminho";
      case "in_progress": return "Serviço em andamento";
      case "completed": return "Serviço concluído";
      default: return "";
    }
  })();

  const formatAddress = () => {
    if (!order.address) return null;
    const addr = order.address;
    return `${addr.street}, ${addr.number}, ${addr.neighborhood}`;
  };

  return (
    <div className="h-full bg-background flex flex-col safe-top">
      {/* Header */}
      <header className="bg-background/80 backdrop-blur-md border-b border-border/50 px-4 py-3 z-10">
        <div className="flex items-center gap-3">
          <button
            onClick={() => navigate("/client/orders")}
            className="size-10 rounded-full flex items-center justify-center hover:bg-accent transition-colors"
          >
            <ChevronLeft className="w-5 h-5 text-foreground" />
          </button>
          <div className="flex-1 min-w-0">
            <h1 className="text-base font-semibold text-foreground leading-tight">Acompanhar pedido</h1>
            <p className="text-xs text-muted-foreground truncate">#{order.id.slice(0, 8)}</p>
          </div>
        </div>
      </header>

      <main className="flex-1 overflow-y-auto animate-fade-in">
        {/* Map */}
        {hasMapCoords && order.status !== "completed" && order.status !== "rated" && order.status !== "paid_out" && (
          <div className="relative">
            <MapView
              center={mapCenter}
              zoom={14}
              markers={mapMarkers}
              height="320px"
              showUserLocation
              className="rounded-none"
            />
            {/* Status pill */}
            <div className="absolute top-3 left-3 right-3 flex justify-center pointer-events-none">
              <div className="bg-card/95 backdrop-blur-md rounded-full px-4 py-2 border border-border/60 shadow-sm flex items-center gap-2">
                <span className="relative flex size-2">
                  <span className="absolute inline-flex h-full w-full rounded-full bg-primary opacity-60 animate-ping" />
                  <span className="relative inline-flex rounded-full size-2 bg-primary" />
                </span>
                <span className="text-xs font-semibold text-foreground">{statusLabel}</span>
              </div>
            </div>
          </div>
        )}

        {/* Completed hero */}
        {hasMapCoords && (order.status === "completed" || order.status === "rated" || order.status === "paid_out") && (
          <div className="mx-4 mt-4 p-8 bg-gradient-to-b from-primary/10 to-primary/[0.03] rounded-3xl border border-primary/15 flex flex-col items-center gap-3">
            <div className="size-16 rounded-full bg-primary/15 flex items-center justify-center">
              <Check className="w-8 h-8 text-primary" strokeWidth={2.5} />
            </div>
            <div className="text-center space-y-1">
              <p className="text-lg font-semibold text-foreground">Serviço concluído</p>
              <p className="text-sm text-muted-foreground">Tudo certo por aqui. Obrigado por usar o Já Limpo.</p>
            </div>
          </div>
        )}

        <div className="p-4 space-y-4">
          {/* Pro Card */}
          {order.pro_id && (
            <section className="p-4 bg-card rounded-2xl border border-border/60 shadow-sm">
              <div className="flex items-center gap-3">
                <img
                  src={proAvatar}
                  alt={proName}
                  className="size-14 rounded-full object-cover ring-2 ring-primary/20"
                />
                <div className="flex-1 min-w-0">
                  <p className="font-semibold text-foreground truncate">{proName}</p>
                  <div className="flex items-center gap-1.5 text-xs text-muted-foreground mt-0.5">
                    <span className="truncate">{serviceName}</span>
                    {order.pro_profile?.rating && (
                      <>
                        <span>•</span>
                        <span className="flex items-center gap-0.5 shrink-0">
                          <span className="text-warning">★</span>
                          {Number(order.pro_profile.rating).toFixed(1)}
                        </span>
                      </>
                    )}
                  </div>
                </div>
                {order.pro_profile?.phone && (
                  <a
                    href={`https://wa.me/55${order.pro_profile.phone.replace(/\D/g, "")}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="size-10 rounded-full bg-primary/10 flex items-center justify-center hover:bg-primary/20 transition-colors"
                    aria-label="Conversar no WhatsApp"
                  >
                    <MessageCircle className="w-5 h-5 text-primary" />
                  </a>
                )}
              </div>

              {/* Realtime chip */}
              {["confirmed", "en_route", "in_progress"].includes(order.status || "") && (
                <div className="mt-3 pt-3 border-t border-border/50 flex items-center gap-2 text-xs text-muted-foreground">
                  <span className="relative flex size-2">
                    <span className="absolute inline-flex h-full w-full rounded-full bg-primary opacity-60 animate-ping" />
                    <span className="relative inline-flex rounded-full size-2 bg-primary" />
                  </span>
                  <span>Atualizações em tempo real</span>
                </div>
              )}
            </section>
          )}

          {/* Timeline */}
          <section className="p-5 bg-card rounded-2xl border border-border/60 shadow-sm">
            <h2 className="text-sm font-semibold text-foreground mb-5">Status do pedido</h2>
            <TimelineStepper steps={timelineSteps} currentStep={currentStep} />
          </section>

          {/* Service Details */}
          <section className="p-4 bg-card rounded-2xl border border-border/60 shadow-sm space-y-3">
            <h3 className="text-sm font-semibold text-foreground">Detalhes do serviço</h3>
            <div className="flex items-center gap-3 text-sm">
              <div className="size-8 rounded-lg bg-accent flex items-center justify-center shrink-0">
                <Clock className="w-4 h-4 text-muted-foreground" />
              </div>
              <span className="text-muted-foreground">Duração <span className="text-foreground font-medium">{order.duration_hours}h</span></span>
            </div>
            <div className="flex items-center gap-3 text-sm">
              <div className="size-8 rounded-lg bg-accent flex items-center justify-center shrink-0">
                <Calendar className="w-4 h-4 text-muted-foreground" />
              </div>
              <span className="text-foreground">
                {new Date(order.scheduled_date + "T00:00:00").toLocaleDateString("pt-BR", { day: "2-digit", month: "long" })} · {order.scheduled_time?.slice(0, 5)}
              </span>
            </div>
            {formatAddress() && (
              <div className="flex items-start gap-3 text-sm">
                <div className="size-8 rounded-lg bg-accent flex items-center justify-center shrink-0">
                  <MapPin className="w-4 h-4 text-muted-foreground" />
                </div>
                <span className="text-foreground leading-relaxed">{formatAddress()}</span>
              </div>
            )}
            <div className="pt-3 border-t border-border/50 flex items-center justify-between">
              <span className="text-sm text-muted-foreground">Total</span>
              <span className="text-lg font-bold text-foreground">R$ {Number(order.total_price).toFixed(2).replace(".", ",")}</span>
            </div>
          </section>

          {/* Actions */}
          <section className="space-y-2">
            <button
              onClick={() => navigate(`/chat/order/${order.id}?as=client`)}
              className="w-full p-4 rounded-2xl border border-border/60 bg-card flex items-center gap-3 hover:bg-accent/60 transition-colors active:scale-[0.99]"
            >
              <div className="size-9 rounded-full bg-primary/10 flex items-center justify-center">
                <MessageCircle className="w-4.5 h-4.5 text-primary" />
              </div>
              <span className="font-medium text-foreground text-sm flex-1 text-left">
                {order.pro_id
                  ? `Conversar com ${order.pro_profile?.full_name?.split(" ")[0] || "profissional"}`
                  : "Abrir chat do pedido"}
              </span>
              <ChevronLeft className="w-4 h-4 text-muted-foreground rotate-180" />
            </button>
            <button
              onClick={() => navigate("/client/support")}
              className="w-full p-4 rounded-2xl border border-border/60 bg-card flex items-center gap-3 hover:bg-accent/60 transition-colors active:scale-[0.99]"
            >
              <div className="size-9 rounded-full bg-accent flex items-center justify-center">
                <HelpCircle className="w-4.5 h-4.5 text-muted-foreground" />
              </div>
              <span className="font-medium text-foreground text-sm flex-1 text-left">Suporte</span>
              <ChevronLeft className="w-4 h-4 text-muted-foreground rotate-180" />
            </button>

            {order.status && ["confirmed", "en_route"].includes(order.status) && (
              <>
                <button
                  onClick={() => navigate(`/client/cancel/${order.id}`)}
                  className="w-full p-4 rounded-2xl border border-destructive/20 bg-destructive/5 flex items-center gap-3 hover:bg-destructive/10 transition-colors active:scale-[0.99]"
                >
                  <div className="size-9 rounded-full bg-destructive/10 flex items-center justify-center">
                    <X className="w-4.5 h-4.5 text-destructive" />
                  </div>
                  <span className="font-medium text-destructive text-sm flex-1 text-left">Cancelar pedido</span>
                </button>
                <p className="text-xs text-center text-muted-foreground pt-1">
                  Cancelamentos podem ter taxa dependendo do horário.
                </p>
              </>
            )}
          </section>
        </div>

        <div className="h-6" />
      </main>

      {/* Bottom Action */}
      {order.status === "completed" && !order.client_rating && (
        <div className="flex-shrink-0 p-4 bg-card/95 backdrop-blur-md border-t border-border/60 safe-bottom">
          <PrimaryButton fullWidth onClick={handleComplete}>
            Avaliar serviço
          </PrimaryButton>
        </div>
      )}
    </div>
  );
}
