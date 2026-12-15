import { useQuery } from "@tanstack/react-query";
import type { OrderStatus } from "@freshflow/shared";
import { api } from "./api";
import type { CustomerOrder as BaseOrder } from "./cart";

export interface OrderSummary {
  orderNo: string; status: OrderStatus; fulfillment: "PICKUP" | "DELIVERY"; totalCentavos: number; createdAt: string; updatedAt: string;
  itemCount: number; lines: number; firstItems: string[]; active: boolean;
}
export type CustomerOrderDetail = Omit<BaseOrder, "status" | "history"> & {
  status: OrderStatus; cancellable: boolean;
  history: { fromStatus: string | null; toStatus: string; at: string; actorRole: string | null; reason: string | null }[];
};
export const MY_ORDERS = ["orders"] as const;
export const orderKey = (orderNo: string) => ["order", orderNo] as const;

export const useMyOrders = () => useQuery({ queryKey: MY_ORDERS, queryFn: () => api<OrderSummary[]>("/orders"), staleTime: 15_000 });
export const useMyOrder = (orderNo: string) =>
  useQuery({ queryKey: orderKey(orderNo), queryFn: () => api<CustomerOrderDetail>(`/orders/${encodeURIComponent(orderNo)}`), staleTime: 15_000 });
