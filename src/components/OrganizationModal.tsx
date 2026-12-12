import React, { useState, useEffect } from "react";
import { motion, AnimatePresence } from "motion/react";
import { X, Plus, Trash2, MapPin, Users, Save } from "lucide-react";
import {
  ContactRole,
  OrgContact,
  Organization,
  OrgKind,
  OrgLocation,
} from "../types/metrology";

interface Props {
  isOpen: boolean;
  initialOrg?: Organization | null;
  defaultKind?: OrgKind;
  onClose: () => void;
  onSave: (org: Organization, isNew: boolean) => void;
}

const CONTACT_ROLES: ContactRole[] = [
  "Quality Manager",
  "Site Coordinator",
  "Billing & PO",
  "Lead Metrologist",
  "Receiving / Logistics",
];

export function OrganizationModal({
  isOpen,
  initialOrg,
  defaultKind = "Customer",
  onClose,
  onSave,
}: Props) {
  const [kind, setKind] = useState<OrgKind>(defaultKind);
  const [name, setName] = useState("");
  const [accountCode, setAccountCode] = useState("");
  const [accreditationOrTerms, setAccreditationOrTerms] = useState("");
  const [locations, setLocations] = useState<OrgLocation[]>([]);
  const [contacts, setContacts] = useState<OrgContact[]>([]);

  useEffect(() => {
    if (initialOrg) {
      setKind(initialOrg.kind);
      setName(initialOrg.name);
      setAccountCode(initialOrg.accountCode);
      setAccreditationOrTerms(initialOrg.accreditationOrTerms);
      setLocations(initialOrg.locations);
      setContacts(initialOrg.contacts);
    } else {
      const defaultLocId = `LOC-${Math.floor(100 + Math.random() * 900)}`;
      setKind(defaultKind);
      setName("");
      setAccountCode(
        defaultKind === "Customer"
          ? `CUST-${Math.floor(100 + Math.random() * 900)}`
          : `SUB-${Math.floor(100 + Math.random() * 900)}`
      );
      setAccreditationOrTerms(
        defaultKind === "Customer" ? "ISO 9001 • NET-30" : "A2LA Accredited • Subcontractor"
      );
      setLocations([
        {
          id: defaultLocId,
          label: "Primary Headquarters",
          address: "",
          cityStateZip: "",
          isPrimary: true,
        },
      ]);
      setContacts([
        {
          id: `CON-${Date.now()}`,
          name: "",
          role: defaultKind === "Customer" ? "Quality Manager" : "Lead Metrologist",
          email: "",
          phone: "",
          locationId: "ALL",
        },
      ]);
    }
  }, [initialOrg, defaultKind, isOpen]);

  const addLocation = () => {
    setLocations((prev) => [
      ...prev,
      {
        id: `LOC-${Math.floor(100 + Math.random() * 900)}`,
        label: `Facility #${prev.length + 1}`,
        address: "",
        cityStateZip: "",
        isPrimary: prev.length === 0,
      },
    ]);
  };

  const updateLocation = (id: string, field: keyof OrgLocation, val: string | boolean) => {
    setLocations((prev) =>
      prev.map((loc) => (loc.id === id ? { ...loc, [field]: val } : loc))
    );
  };

  const removeLocation = (id: string) => {
    if (locations.length <= 1) return;
    setLocations((prev) => prev.filter((l) => l.id !== id));
  };

  const addContact = () => {
    setContacts((prev) => [
      ...prev,
      {
        id: `CON-${Date.now()}-${prev.length}`,
        name: "",
        role: "Site Coordinator",
        email: "",
        phone: "",
        locationId: locations[0]?.id || "ALL",
      },
    ]);
  };

  const updateContact = (id: string, field: keyof OrgContact, val: string) => {
    setContacts((prev) =>
      prev.map((c) => (c.id === id ? { ...c, [field]: val } : c))
    );
  };

  const removeContact = (id: string) => {
    if (contacts.length <= 1) return;
    setContacts((prev) => prev.filter((c) => c.id !== id));
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;

    const orgRecord: Organization = {
      id:
        initialOrg?.id ||
        `ORG-${kind === "Customer" ? "CUST" : "CONT"}-${Math.floor(10 + Math.random() * 89)}`,
      kind,
      name: name.trim(),
      accountCode: accountCode.trim(),
      accreditationOrTerms: accreditationOrTerms.trim(),
      locations,
      contacts,
    };

    onSave(orgRecord, !initialOrg);
    onClose();
  };

  return (
    <AnimatePresence>
      {isOpen && (
        <>
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={onClose}
            className="fixed inset-0 bg-black/70 backdrop-blur-xs z-40"
          />
          <motion.div
            initial={{ opacity: 0, scale: 0.96, y: 12 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 12 }}
            transition={{ type: "spring", stiffness: 380, damping: 30 }}
            className="fixed inset-6 max-w-4xl mx-auto my-auto h-fit max-h-[88vh] bg-zinc-900 border border-zinc-800 rounded-2xl shadow-2xl z-50 flex flex-col overflow-hidden"
          >
            <div className="px-6 py-4 border-b border-zinc-800/80 flex items-center justify-between">
              <div>
                <span className="text-[11px] font-mono uppercase text-indigo-400">
                  {initialOrg ? `Editing ${initialOrg.id}` : "New Directory Entity"}
                </span>
                <h2 className="text-base font-semibold text-zinc-100">
                  {initialOrg ? `Edit ${kind}` : `Register ${kind}`}
                </h2>
              </div>
              <button
                onClick={onClose}
                className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto p-6 space-y-6 text-xs">
              {/* Entity Type & Core Info */}
              <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
                <div className="space-y-1.5">
                  <label className="text-zinc-400">Entity Classification</label>
                  <select
                    value={kind}
                    disabled={!!initialOrg}
                    onChange={(e) => setKind(e.target.value as OrgKind)}
                    className="w-full h-9 px-3 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100 focus:outline-none focus:border-indigo-500 disabled:opacity-60"
                  >
                    <option value="Customer">Customer (Asset Owner)</option>
                    <option value="Contractor">Contractor (Sub-Lab)</option>
                  </select>
                </div>

                <div className="md:col-span-2 space-y-1.5">
                  <label className="text-zinc-400">Organization Name *</label>
                  <input
                    required
                    type="text"
                    placeholder="e.g., Horizon Precision Aerospace"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    className="w-full h-9 px-3 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100 focus:outline-none focus:border-indigo-500"
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="text-zinc-400">Account / Vendor Code</label>
                  <input
                    type="text"
                    value={accountCode}
                    onChange={(e) => setAccountCode(e.target.value)}
                    className="w-full h-9 px-3 rounded-lg bg-zinc-950 border border-zinc-800 font-mono text-indigo-300 focus:outline-none focus:border-indigo-500"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="text-zinc-400">Quality Accreditation / Billing Terms</label>
                <input
                  type="text"
                  value={accreditationOrTerms}
                  onChange={(e) => setAccreditationOrTerms(e.target.value)}
                  className="w-full h-9 px-3 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-200 focus:outline-none focus:border-indigo-500"
                />
              </div>

              {/* Multiple Locations Builder */}
              <div className="space-y-2.5 pt-2 border-t border-zinc-800/80">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-zinc-200 flex items-center gap-1.5">
                    <MapPin className="w-3.5 h-3.5 text-indigo-400" />
                    Facility Locations ({locations.length})
                  </span>
                  <button
                    type="button"
                    onClick={addLocation}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" /> Add Location
                  </button>
                </div>

                <div className="space-y-2">
                  {locations.map((loc) => (
                    <div
                      key={loc.id}
                      className="grid grid-cols-12 gap-2 items-center p-2.5 rounded-xl bg-zinc-950 border border-zinc-800/90"
                    >
                      <div className="col-span-3">
                        <input
                          type="text"
                          placeholder="Site / Plant Label"
                          value={loc.label}
                          onChange={(e) => updateLocation(loc.id, "label", e.target.value)}
                          className="w-full h-8 px-2.5 rounded bg-zinc-900 border border-zinc-800 text-zinc-100 focus:outline-none focus:border-indigo-500"
                        />
                      </div>
                      <div className="col-span-4">
                        <input
                          type="text"
                          placeholder="Street Address / Bldg"
                          value={loc.address}
                          onChange={(e) => updateLocation(loc.id, "address", e.target.value)}
                          className="w-full h-8 px-2.5 rounded bg-zinc-900 border border-zinc-800 text-zinc-200 focus:outline-none focus:border-indigo-500"
                        />
                      </div>
                      <div className="col-span-4">
                        <input
                          type="text"
                          placeholder="City, State ZIP"
                          value={loc.cityStateZip}
                          onChange={(e) => updateLocation(loc.id, "cityStateZip", e.target.value)}
                          className="w-full h-8 px-2.5 rounded bg-zinc-900 border border-zinc-800 text-zinc-200 focus:outline-none focus:border-indigo-500"
                        />
                      </div>
                      <div className="col-span-1 flex justify-end">
                        <button
                          type="button"
                          onClick={() => removeLocation(loc.id)}
                          className="p-1.5 text-zinc-500 hover:text-rose-400 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Role-Based Contacts Builder */}
              <div className="space-y-2.5 pt-2 border-t border-zinc-800/80">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-zinc-200 flex items-center gap-1.5">
                    <Users className="w-3.5 h-3.5 text-indigo-400" />
                    Role-Assigned Contacts ({contacts.length})
                  </span>
                  <button
                    type="button"
                    onClick={addContact}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" /> Add Contact
                  </button>
                </div>

                <div className="space-y-2">
                  {contacts.map((contact) => (
                    <div
                      key={contact.id}
                      className="grid grid-cols-12 gap-2 items-center p-2.5 rounded-xl bg-zinc-950 border border-zinc-800/90"
                    >
                      <div className="col-span-3">
                        <input
                          type="text"
                          placeholder="Full Name"
                          value={contact.name}
                          onChange={(e) => updateContact(contact.id, "name", e.target.value)}
                          className="w-full h-8 px-2.5 rounded bg-zinc-900 border border-zinc-800 text-zinc-100 focus:outline-none focus:border-indigo-500"
                        />
                      </div>
                      <div className="col-span-3">
                        <select
                          value={contact.role}
                          onChange={(e) => updateContact(contact.id, "role", e.target.value)}
                          className="w-full h-8 px-2 rounded bg-zinc-900 border border-zinc-800 text-indigo-300 focus:outline-none focus:border-indigo-500"
                        >
                          {CONTACT_ROLES.map((r) => (
                            <option key={r} value={r}>
                              {r}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="col-span-3">
                        <input
                          type="email"
                          placeholder="email@company.com"
                          value={contact.email}
                          onChange={(e) => updateContact(contact.id, "email", e.target.value)}
                          className="w-full h-8 px-2.5 rounded bg-zinc-900 border border-zinc-800 text-zinc-200 focus:outline-none focus:border-indigo-500"
                        />
                      </div>
                      <div className="col-span-2">
                        <select
                          value={contact.locationId}
                          onChange={(e) => updateContact(contact.id, "locationId", e.target.value)}
                          className="w-full h-8 px-2 rounded bg-zinc-900 border border-zinc-800 text-zinc-300 focus:outline-none focus:border-indigo-500"
                        >
                          <option value="ALL">All Locations</option>
                          {locations.map((loc) => (
                            <option key={loc.id} value={loc.id}>
                              {loc.label}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="col-span-1 flex justify-end">
                        <button
                          type="button"
                          onClick={() => removeContact(contact.id)}
                          className="p-1.5 text-zinc-500 hover:text-rose-400 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="pt-4 border-t border-zinc-800/80 flex justify-end gap-2.5">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-2 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer"
                >
                  Cancel
                </button>
                <motion.button
                  whileTap={{ scale: 0.97 }}
                  type="submit"
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-lg font-medium bg-indigo-600 hover:bg-indigo-500 text-white cursor-pointer"
                >
                  <Save className="w-3.5 h-3.5" />
                  Save {kind} & Log Revision
                </motion.button>
              </div>
            </form>
          </motion.div>
        </>
      )}
    </AnimatePresence>
  );
}