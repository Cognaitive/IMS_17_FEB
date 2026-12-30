import { Navigate, useParams, useSearchParams } from "react-router-dom";
import { useContext } from "react";
import { AuthContext } from "../../context/AuthContext";
import { isStoreAdmin } from "../../utils/roles";
import { dashboardViewPath } from "./imsPage";

export default function BoutiqueRedirect({ kind }) {
  const { user } = useContext(AuthContext);
  const { customerId, staffId } = useParams();
  const [params] = useSearchParams();
  const owner = isStoreAdmin(user);

  if (kind === "customer") {
    return <Navigate to={dashboardViewPath({ view: owner ? "boutique" : "customers", customer: customerId })} replace />;
  }
  if (kind === "customers") {
    return <Navigate to={dashboardViewPath({ view: owner ? "boutique" : "customers", pivot: owner ? "customer" : undefined })} replace />;
  }
  if (kind === "staff") {
    if (!owner) return <Navigate to={dashboardViewPath({ view: "customers" })} replace />;
    return <Navigate to={dashboardViewPath({ view: "boutique", staff: staffId, pivot: "staff" })} replace />;
  }
  if (kind === "staffList") {
    if (!owner) return <Navigate to={dashboardViewPath({ view: "customers" })} replace />;
    return <Navigate to={dashboardViewPath({ view: "boutique", panel: "staff" })} replace />;
  }
  if (kind === "sales") {
    if (!owner) return <Navigate to={dashboardViewPath({ view: "customers" })} replace />;
    const pivot = params.get("view") === "products" ? "product" : "customer";
    return <Navigate to={dashboardViewPath({ view: "boutique", pivot })} replace />;
  }
  return <Navigate to={dashboardViewPath({ view: owner ? "boutique" : "customers" })} replace />;
}
