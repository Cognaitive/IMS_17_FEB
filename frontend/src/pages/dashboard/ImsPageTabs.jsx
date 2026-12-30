import { isStoreAdmin } from "../../utils/roles";

export default function ImsPageTabs({ user, view, onChange }) {
  const owner = isStoreAdmin(user);
  const tabs = owner
    ? [
        { id: "inventory", label: "Inventory" },
        { id: "boutique", label: "Boutique" },
      ]
    : [
        { id: "inventory", label: "Inventory" },
        { id: "customers", label: "Customers" },
      ];

  return (
    <div className="ims-page-tabs" role="tablist" aria-label="IMS sections">
      {tabs.map((tab) => (
        <button
          key={tab.id}
          type="button"
          role="tab"
          aria-selected={view === tab.id}
          className={view === tab.id ? "active" : ""}
          onClick={() => onChange(tab.id)}
        >
          {tab.label}
        </button>
      ))}
    </div>
  );
}
