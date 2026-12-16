import "@fontsource/young-serif/400.css";
import "@fontsource/instrument-sans/400.css";
import "@fontsource/instrument-sans/600.css";
import "@fontsource/ibm-plex-mono/400.css";
import "./styles/tokens.css";
import "./styles/base.css";
import "./styles/shell.css";
import "./styles/shop.css";
import React from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ApiError } from "./lib/api";
import { SessionProvider } from "./lib/session";
import { GuestOnly, RequireAuth, RequirePermission, RequireStaff } from "./components/guards";
import { CustomerLayout } from "./layouts/CustomerLayout";
import { StaffLayout } from "./layouts/StaffLayout";
import { STAFF_NAV } from "./layouts/staffNav";
import { Products } from "./pages/Products";
import { Cart } from "./pages/Cart";
import { Checkout } from "./pages/Checkout";
import { OrderPlaced } from "./pages/OrderPlaced";
import { MyOrders } from "./pages/MyOrders";
import { OrderDetail } from "./pages/OrderDetail";
import { Login } from "./pages/Login";
import { Register } from "./pages/Register";
import { ChangePassword } from "./pages/ChangePassword";
import { Account } from "./pages/Account";
import { NotFound } from "./pages/NotFound";
import { NotBuilt } from "./pages/NotBuilt";
import { Dashboard } from "./pages/staff/Dashboard";
import { Users } from "./pages/staff/Users";
import { StaffOrders } from "./pages/staff/StaffOrders";
import { Inventory } from "./pages/staff/Inventory";
import { Movements } from "./pages/staff/Movements";
import { Materials } from "./pages/staff/Materials";
import { Pos } from "./pages/staff/Pos";
import { Products as StaffProducts } from "./pages/staff/Products";
import { StaffConcerns } from "./pages/staff/StaffConcerns";
import { Concerns, ConcernDetail } from "./pages/Concerns";
import { Members } from "./pages/staff/Members";
import { Employees } from "./pages/staff/Employees";
import { Roles } from "./pages/staff/Roles";
import { AuditLog } from "./pages/staff/AuditLog";
import { Reports } from "./pages/staff/Reports";
import { ScrollRegions } from "./components/ScrollRegions";

const queryClient = new QueryClient({
  defaultOptions: {
    // Do not retry answers the server meant (4xx); retry once for network or server trouble.
    queries: { staleTime: 30_000, retry: (n, e) => !(e instanceof ApiError && e.status >= 400 && e.status < 500) && n < 1 },
  },
});

const built: Record<string, React.ReactNode> = {
  "/staff/users": <Users />,
  "/staff/orders": <StaffOrders />,
  "/staff/inventory": <Inventory />,
  "/staff/movements": <Movements />,
  "/staff/materials": <Materials />,
  "/staff/pos": <Pos />,
  "/staff/products": <StaffProducts />,
  "/staff/concerns": <StaffConcerns />,
  "/staff/members": <Members />,
  "/staff/employees": <Employees />,
  "/staff/roles": <Roles />,
  "/staff/audit": <AuditLog />,
  "/staff/reports": <Reports />,
};
const auth = (el: React.ReactNode) => <RequireAuth>{el}</RequireAuth>;

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>
      <SessionProvider>
        <ScrollRegions />
        <BrowserRouter>
          <Routes>
            <Route path="/login" element={<GuestOnly><Login /></GuestOnly>} />
            <Route path="/register" element={<GuestOnly><Register /></GuestOnly>} />
            <Route path="/change-password" element={auth(<ChangePassword />)} />

            <Route element={<CustomerLayout />}>
              <Route index element={<Products />} />
              <Route path="products" element={<Products />} />
              <Route path="cart" element={auth(<RequirePermission permission="order.place"><Cart /></RequirePermission>)} />
              <Route path="checkout" element={auth(<RequirePermission permission="order.place"><Checkout /></RequirePermission>)} />
              <Route path="checkout/placed/:orderNo" element={auth(<RequirePermission permission="order.view_own"><OrderPlaced /></RequirePermission>)} />
              <Route path="orders" element={auth(<RequirePermission permission="order.view_own"><MyOrders /></RequirePermission>)} />
              <Route path="orders/:orderNo" element={auth(<RequirePermission permission="order.view_own"><OrderDetail /></RequirePermission>)} />
              <Route path="concerns" element={auth(<RequirePermission permission="concern.submit"><Concerns /></RequirePermission>)} />
              <Route path="concerns/:id" element={auth(<RequirePermission permission="concern.submit"><ConcernDetail /></RequirePermission>)} />
              <Route path="account" element={auth(<Account />)} />
              <Route path="*" element={<NotFound />} />
            </Route>

            <Route path="/staff" element={auth(<RequireStaff><StaffLayout /></RequireStaff>)}>
              <Route index element={<Dashboard />} />
              <Route path="account" element={<Account />} />
              {STAFF_NAV.filter((n) => n.permission).map((n) => (
                <Route key={n.to} path={n.to.replace("/staff/", "")}
                  element={<RequirePermission permission={n.permission!}>{built[n.to] ?? <NotBuilt title={n.label} />}</RequirePermission>} />
              ))}
              <Route path="*" element={<NotFound />} />
            </Route>
          </Routes>
        </BrowserRouter>
      </SessionProvider>
    </QueryClientProvider>
  </React.StrictMode>,
);
