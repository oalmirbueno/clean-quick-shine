import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { ganhoDiarista, definirComissaoDoPlano } from "@/lib/ganhoDiarista";
import { parseLocalDate } from "@/lib/utils";
import { useAuth } from "@/contexts/AuthContext";
import type { Tables } from "@/integrations/supabase/types";
import { toast } from "sonner";

export type ProProfile = Tables<"pro_profiles">;
export type ProMetrics = Tables<"pro_metrics">;
export type ProPlan = Tables<"pro_plans">;

export interface ProFullData {
  profile: {
    full_name: string | null;
    avatar_url: string | null;
    phone: string | null;
  } | null;
  proProfile: ProProfile | null;
  metrics: ProMetrics | null;
  plan: ProPlan | null;
  balance: number;
}

export function useCurrentProData() {
  const { user } = useAuth();

  return useQuery({
    queryKey: ["current_pro_data", user?.id],
    queryFn: async (): Promise<ProFullData> => {
      if (!user?.id) {
        return { profile: null, proProfile: null, metrics: null, plan: null, balance: 0 };
      }

      // Parallel fetch all data
      const [profileRes, proProfileRes, metricsRes, subscriptionRes, completedOrdersRes] = await Promise.all([
        supabase.from("profiles").select("full_name, avatar_url, phone").eq("user_id", user.id).maybeSingle(),
        supabase.from("pro_profiles").select("*").eq("user_id", user.id).maybeSingle(),
        supabase.from("pro_metrics").select("*").eq("user_id", user.id).maybeSingle(),
        supabase.from("pro_subscriptions").select("*, plan:pro_plans(*)").eq("user_id", user.id).eq("status", "active").maybeSingle(),
        supabase.from("orders").select("*").eq("pro_id", user.id).in("status", ["completed", "rated"]),
      ]);

      const profile = profileRes.data;
      const proProfile = proProfileRes.data;
      const metrics = metricsRes.data;
      const subscription = subscriptionRes.data;
      const completedOrders = completedOrdersRes.data;
      definirComissaoDoPlano((subscription?.plan as any)?.commission_percent);

      // Pro typically gets ~80% of order value (simplified calculation)
      const balance = completedOrders?.reduce((sum, order) => {
        return sum + ganhoDiarista(order);
      }, 0) || 0;

      return {
        profile,
        proProfile,
        metrics,
        plan: subscription?.plan as ProPlan | null,
        balance,
      };
    },
    enabled: !!user?.id,
  });
}

export interface AssignedOrder {
  id: string;
  serviceName: string;
  clientName: string;
  city: string;
  neighborhood: string;
  street: string;
  number: string;
  date: string;
  time: string;
  status: string;
  totalPrice: number;
  proEarning: number;
  scheduledDate: string;
  scheduledTime: string;
  address?: { lat: number | null; lng: number | null };
}

export function useAssignedOrders() {
  const { user } = useAuth();

  return useQuery({
    queryKey: ["assigned_orders", user?.id],
    queryFn: async (): Promise<AssignedOrder[]> => {
      if (!user?.id) return [];

      const { data: orders, error } = await supabase
        .from("orders")
        .select(`
          *,
          services:service_id (name),
          addresses:address_id (city, neighborhood, street, number, lat, lng)
        `)
        .eq("pro_id", user.id)
        .in("status", ["confirmed", "en_route", "in_progress"])
        .order("scheduled_date", { ascending: true })
        .order("scheduled_time", { ascending: true });

      if (error || !orders || orders.length === 0) return [];

      // Fetch client names
      const clientIds = [...new Set(orders.map(o => o.client_id))];
      const { data: pessoas } = await supabase
        .from("pessoas_dos_meus_pedidos" as never)
        .select("user_id, full_name")
        .in("user_id", clientIds);
      const profiles = pessoas as unknown as { user_id: string; full_name: string | null }[] | null;

      const profileMap = new Map(profiles?.map(p => [p.user_id, p.full_name]) || []);

      const today = new Date();
      const tomorrow = new Date(today);
      tomorrow.setDate(tomorrow.getDate() + 1);

      return orders.map(order => {
        const scheduledDate = parseLocalDate(order.scheduled_date);
        let dateLabel = scheduledDate.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
        if (scheduledDate.toDateString() === today.toDateString()) dateLabel = "Hoje";
        else if (scheduledDate.toDateString() === tomorrow.toDateString()) dateLabel = "Amanhã";

        return {
          id: order.id,
          serviceName: (order.services as any)?.name || "Serviço",
          clientName: profileMap.get(order.client_id) || "Cliente",
          city: (order.addresses as any)?.city || "",
          neighborhood: (order.addresses as any)?.neighborhood || "",
          street: (order.addresses as any)?.street || "",
          number: (order.addresses as any)?.number || "",
          date: dateLabel,
          time: order.scheduled_time.slice(0, 5),
          status: order.status || "confirmed",
          totalPrice: Number(order.total_price),
          proEarning: ganhoDiarista(order),
          scheduledDate: order.scheduled_date,
          scheduledTime: order.scheduled_time,
          address: {
            lat: (order.addresses as any)?.lat,
            lng: (order.addresses as any)?.lng,
          },
        };
      });
    },
    enabled: !!user?.id,
    refetchInterval: 30000,
  });
}

export interface AvailableOrder {
  id: string;
  serviceName: string;
  city: string;
  neighborhood: string;
  date: string;
  time: string;
  proEarning: number;
  distance: number;
  eliteOnly: boolean;
  scheduledDate: string;
  scheduledTime: string;
  zoneName: string | null;
  zoneCenterLat: number | null;
  zoneCenterLng: number | null;
}

export function useAvailableOrdersForPro() {
  const { user } = useAuth();

  return useQuery({
    queryKey: ["available_orders_for_pro", user?.id],
    queryFn: async (): Promise<AvailableOrder[]> => {
      if (!user?.id) return [];

      // Get pro's zones
      const { data: proZones } = await supabase
        .from("pro_zones")
        .select("zone_id")
        .eq("user_id", user.id);

      const zoneIds = proZones?.map(z => z.zone_id) || [];

      // Get declined order IDs for this pro
      const { data: declinedOrders } = await supabase
        .from("pro_declined_orders")
        .select("order_id")
        .eq("user_id", user.id);
      
      const declinedIds = declinedOrders?.map(d => d.order_id) || [];

      // Pedidos disponíveis via VIEW SEGURA: expõe só bairro/cidade/zona
      // (sem rua/número/complemento/CEP/geo nem client_id/notes antes do
      // aceite). A view já filtra pro_id nulo + scheduled/matching + diarista
      // verificada; endereço completo só fica visível depois de aceitar.
      // A view não está nos tipos gerados; descrevemos a linha localmente.
      type AvailableOrderRow = {
        id: string;
        service_id: string;
        scheduled_date: string;
        scheduled_time: string;
        duration_hours: number;
        total_price: number;
        discount?: number | null;
        status: string;
        city: string | null;
        neighborhood: string | null;
        zone_id: string | null;
        zone_name?: string | null;
        zone_center_lat?: number | null;
        zone_center_lng?: number | null;
      };

      const { data: viewRows, error } = await supabase
        .from("available_orders_safe" as never)
        .select("*")
        .gte("scheduled_date", new Date().toISOString().split("T")[0])
        .order("scheduled_date", { ascending: true })
        .order("scheduled_time", { ascending: true })
        .limit(20);

      const orders = (viewRows ?? []) as unknown as AvailableOrderRow[];
      if (error || orders.length === 0) return [];

      // Filter out declined orders client-side
      const filteredOrders = declinedIds.length > 0
        ? orders.filter((o) => !declinedIds.includes(o.id))
        : orders;

      // Serviços (nome). Endereço seguro já vem embutido na view.
      const serviceIds = [...new Set(filteredOrders.map((o) => o.service_id))];

      const servicesResult = await supabase
        .from("services").select("id, name, requires_pro_plan").in("id", serviceIds);

      const services = servicesResult.data || [];

      // Get pro's current location for distance calculation (simplified)
      const { data: proProfile } = await supabase
        .from("pro_profiles")
        .select("current_lat, current_lng")
        .eq("user_id", user.id)
        .maybeSingle();

      // Get pro's plan to check elite access
      const { data: subscription } = await supabase
        .from("pro_subscriptions")
        .select("plan:pro_plans(type)")
        .eq("user_id", user.id)
        .eq("status", "active")
        .maybeSingle();

      const proHasPaidPlan = !!subscription?.plan?.type && subscription.plan.type !== "free";

      // Format orders
      const today = new Date();
      const tomorrow = new Date(today);
      tomorrow.setDate(tomorrow.getDate() + 1);

      return filteredOrders.map((order) => {
        const service = services.find(s => s.id === order.service_id);
        const address = { city: order.city ?? "", neighborhood: order.neighborhood ?? "" };

        const scheduledDate = parseLocalDate(order.scheduled_date);
        let dateLabel = scheduledDate.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
        
        if (scheduledDate.toDateString() === today.toDateString()) {
          dateLabel = "Hoje";
        } else if (scheduledDate.toDateString() === tomorrow.toDateString()) {
          dateLabel = "Amanhã";
        }

        // Pro earns ~80% of total price
        const proEarning = ganhoDiarista(order);

        // Check if this service requires a paid pro plan
        const isProOnly = !!(service as any)?.requires_pro_plan;

        // Consistent distance based on order ID hash (deterministic)
        const hashCode = order.id.split('').reduce((a, b) => { a = ((a << 5) - a) + b.charCodeAt(0); return a & a; }, 0);
        const distance = Math.round((Math.abs(hashCode % 50) / 10 + 0.5) * 10) / 10;

        return {
          id: order.id,
          serviceName: service?.name || "Serviço",
          city: address?.city || "",
          neighborhood: address?.neighborhood || "",
          date: dateLabel,
          time: order.scheduled_time.slice(0, 5),
          proEarning,
          distance,
          eliteOnly: isProOnly,
          scheduledDate: order.scheduled_date,
          scheduledTime: order.scheduled_time,
          zoneName: order.zone_name ?? null,
          zoneCenterLat: order.zone_center_lat != null ? Number(order.zone_center_lat) : null,
          zoneCenterLng: order.zone_center_lng != null ? Number(order.zone_center_lng) : null,
        };
      }).filter(order => {
        // Filter out pro-plan-only orders if pro doesn't have a paid plan
        if (order.eliteOnly && !proHasPaidPlan) return false;
        return true;
      });
    },
    enabled: !!user?.id,
    refetchInterval: 30000, // Refresh every 30 seconds
  });
}

export function useToggleProAvailability() {
  const { user } = useAuth();

  const toggleAvailability = async (currentStatus: boolean) => {
    if (!user?.id) return;

    const { error } = await supabase
      .from("pro_profiles")
      .update({ available_now: !currentStatus })
      .eq("user_id", user.id);

    if (error) throw error;
  };

  return { toggleAvailability };
}

export function useAcceptOrder() {
  const { user } = useAuth();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (orderId: string) => {
      if (!user?.id) throw new Error("Usuário não autenticado");

      // Update order: assign pro and change status to confirmed
      const { data, error } = await supabase
        .from("orders")
        .update({
          pro_id: user.id,
          status: "confirmed",
          updated_at: new Date().toISOString()
        })
        .eq("id", orderId)
        .is("pro_id", null) // Only if not yet assigned
        .in("status", ["scheduled", "matching"])
        .select("id");

      // O banco explica o motivo (ex.: já tem serviço nesse horário).
      if (error) throw new Error(/serviço nesse dia|não está liberado/.test(error.message) ? error.message : "Erro ao aceitar pedido. Tente novamente.");
      // RLS/concorrência: se nenhuma linha foi atualizada, o pedido já foi
      // aceito por outra diarista ou o pro ainda não tem permissão para aceitar.
      // Sem esta checagem o app mostrava "Pedido aceito com sucesso!" falsamente.
      if (!data || data.length === 0) {
        throw new Error("Este pedido não está mais disponível. Ele pode já ter sido aceito por outra profissional.");
      }

      return orderId;
    },
    onSuccess: (orderId) => {
      toast.success("Pedido aceito com sucesso!");
      // Invalidate queries to refresh data
      queryClient.invalidateQueries({ queryKey: ["available_orders_for_pro"] });
      queryClient.invalidateQueries({ queryKey: ["pro_orders"] });
    },
    onError: (error) => {
      console.error("Error accepting order:", error);
      toast.error(error.message || "Erro ao aceitar pedido. Tente novamente.");
      queryClient.invalidateQueries({ queryKey: ["available_orders_for_pro"] });
    },
  });
}

export function useDeclineOrder() {
  const { user } = useAuth();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (orderId: string) => {
      if (!user?.id) throw new Error("Usuário não autenticado");

      const { error } = await supabase
        .from("pro_declined_orders")
        .insert({ user_id: user.id, order_id: orderId });

      if (error) throw error;
      return orderId;
    },
    onSuccess: (orderId) => {
      toast.success("Pedido recusado");
      // Invalidate to refresh - in production you'd filter out declined orders
      queryClient.invalidateQueries({ queryKey: ["available_orders_for_pro"] });
    },
    onError: (error) => {
      console.error("Error declining order:", error);
      toast.error("Erro ao recusar pedido. Tente novamente.");
    },
  });
}
