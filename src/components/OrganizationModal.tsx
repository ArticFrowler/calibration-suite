import React, { useState, useEffect } from "react";
import { motion } from "motion/react";
import { AttachmentLink, FilePicker, PendingFileRow } from "./ui/FilePicker";
import * as api from "../data/api";
import { Modal } from "./ui/Modal";
import { newId } from "../utils/ids";
import { X, Plus, Trash2, MapPin, Users, Save, Award, EyeOff, RotateCcw } from "lucide-react";
import { useDb } from "../data/hooks";
import {
  AccreditationHeld,
  ContactRole,
  ContractorContact,
  ContractorSite,
  Organization,
  PaymentTerms,
  VendorKind,
  PAYMENT_TERMS,
} from "../types/metrology";
import { ContractorDraft } from "../data/api";

interface Props {
  isOpen: boolean;
  initialOrg?: Organization | null;
  onClose: () => void;
  /** Saves the contractor; rejects with a message if it can't be saved. */
  onSave: (org: ContractorDraft, isNew: boolean) => Promise<unknown>;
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
  onClose,
  onSave,
}: Props) {
  const [name, setName] = useState("");
  const [accountCode, setAccountCode] = useState("");
  const [vendorKind, setVendorKind] = useState<VendorKind>("Cal contractor");
  const [paymentTerms, setPaymentTerms] = useState<PaymentTerms>("NET-30");
  const [locations, setLocations] = useState<ContractorSite[]>([]);
  const [contacts, setContacts] = useState<ContractorContact[]>([]);
  const [accreditations, setAccreditations] = useState<AccreditationHeld[]>([]);
  const [showInactiveRows, setShowInactiveRows] = useState(false);
  // A site being marked inactive while contacts still use it: ask where they move (I7).
  const [moveContactsFrom, setMoveContactsFrom] = useState<string | null>(null);
  const [moveContactsTo, setMoveContactsTo] = useState("ALL");
  const db = useDb();

  useEffect(() => {
    if (initialOrg) {
      setName(initialOrg.name);
      setAccountCode(initialOrg.accountCode);
      setVendorKind(initialOrg.vendorKind);
      setPaymentTerms(initialOrg.paymentTerms);
      setAccreditations(initialOrg.accreditationsHeld);
      setLocations(initialOrg.locations);
      setContacts(initialOrg.contacts);
    } else {
      const defaultLocId = newId("LOC");
      setName("");
      // Account / vendor code is the contractor's own number for you; left for you to enter.
      setAccountCode("");
      setVendorKind("Cal contractor");
      setPaymentTerms(db.settings.defaultPaymentTerms);
      setAccreditations([]);
      setLocations([
        {
          id: defaultLocId,
          label: "Primary Headquarters",
          address: "",
          cityStateZip: "",
          isPrimary: true,
          active: true,
        },
      ]);
      setContacts([
        {
          id: newId("CON"),
          name: "",
          role: "Lead Metrologist",
          email: "",
          phone: "",
          locationId: "ALL",
          active: true,
        },
      ]);
    }
  }, [initialOrg, isOpen]);

  const addLocation = () => {
    setLocations((prev) => [
      ...prev,
      {
        id: newId("LOC"),
        label: `Facility #${prev.length + 1}`,
        address: "",
        cityStateZip: "",
        isPrimary: prev.length === 0,
        active: true,
      },
    ]);
  };

  const updateLocation = (id: string, field: keyof ContractorSite, val: string | boolean) => {
    setLocations((prev) =>
      prev.map((loc) => (loc.id === id ? { ...loc, [field]: val } : loc))
    );
  };

  // Nothing is deleted: a site is marked inactive and hidden behind "Show inactive".
  const removeLocation = (id: string) => {
    const inUse = contacts.some((c) => c.active && c.locationId === id);
    if (inUse) {
      setMoveContactsFrom(id);
      setMoveContactsTo("ALL");
      return;
    }
    setLocations((prev) => prev.map((l) => (l.id === id ? { ...l, active: false } : l)));
  };

  const confirmMoveContacts = () => {
    if (!moveContactsFrom) return;
    setContacts((prev) =>
      prev.map((c) => (c.locationId === moveContactsFrom ? { ...c, locationId: moveContactsTo } : c))
    );
    setLocations((prev) => prev.map((l) => (l.id === moveContactsFrom ? { ...l, active: false } : l)));
    setMoveContactsFrom(null);
  };

  const addContact = () => {
    setContacts((prev) => [
      ...prev,
      {
        id: newId("CON"),
        name: "",
        role: "Site Coordinator",
        email: "",
        phone: "",
        locationId: locations[0]?.id || "ALL",
        active: true,
      },
    ]);
  };

  const updateContact = (id: string, field: keyof ContractorContact, val: string) => {
    setContacts((prev) =>
      prev.map((c) => (c.id === id ? { ...c, [field]: val } : c))
    );
  };

  const removeContact = (id: string) => {
    setContacts((prev) => prev.map((c) => (c.id === id ? { ...c, active: false } : c)));
  };

  // Accreditation certificates picked here, uploaded after the contractor saves.
  const [accFiles, setAccFiles] = useState<Record<string, File>>({});
  const [saving, setSaving] = useState(false);
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || saving) return;

    const orgRecord: ContractorDraft = {
      id: initialOrg?.id || newId("ORG-CONT"),
      name: name.trim(),
      accountCode: accountCode.trim(),
      vendorKind,
      paymentTerms,
      accreditationsHeld: accreditations.filter((a) => a.accreditationId),
      locations,
      contacts,
    };

    setSaving(true);
    try {
      await onSave(orgRecord, !initialOrg);
      for (const [accId, file] of Object.entries(accFiles)) {
        if (!orgRecord.accreditationsHeld.some((h) => h.accreditationId === accId)) continue;
        const att = await api.addAttachment({ type: "Contractor", id: orgRecord.id }, file, "Certificate", `Accreditation certificate (${accId})`);
        await api.setAccreditationCertificate(orgRecord.id, accId, att.id);
      }
      onClose();
    } catch {
      // The error toast is shown by the caller; the form stays open so nothing is lost.
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={isOpen} onRequestClose={onClose} size="md">
            <div className="px-6 py-4 border-b border-zinc-800/80 flex items-center justify-between">
              <div>
                <span className="text-[0.75rem] font-mono uppercase text-indigo-400">
                  {initialOrg ? `Editing ${initialOrg.id}` : "New Directory Entity"}
                </span>
                <h2 className="text-base font-semibold text-zinc-100">
                  {initialOrg ? "Edit Contractor" : "Add Contractor"}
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
                <div className="md:col-span-3 space-y-1.5">
                  <label className="text-zinc-400">Contractor Name *</label>
                  <input
                    required
                    type="text"
                    placeholder="e.g., Apex Metrology"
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

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <label className="text-zinc-400" htmlFor="vendor-kind">What they are</label>
                  <select
                    id="vendor-kind"
                    value={vendorKind}
                    onChange={(e) => setVendorKind(e.target.value as VendorKind)}
                    className="w-full h-9 px-3 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-200 focus:outline-none focus:border-indigo-500"
                  >
                    <option value="Cal contractor">Calibration contractor</option>
                    <option value="Supplier">Supplier (equipment, parts)</option>
                    <option value="Both">Both</option>
                  </select>
                </div>
                <div className="space-y-1.5">
                  <label className="text-zinc-400" htmlFor="vendor-terms">Payment terms</label>
                  <select
                    id="vendor-terms"
                    value={paymentTerms}
                    onChange={(e) => setPaymentTerms(e.target.value as PaymentTerms)}
                    className="w-full h-9 px-3 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-200 focus:outline-none focus:border-indigo-500"
                  >
                    {PAYMENT_TERMS.map((t) => (
                      <option key={t}>{t}</option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Accreditations held (Part E item 6): record keeping only, never printed on the app's certs */}
              <div className="space-y-2 pt-2 border-t border-zinc-800/80">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-zinc-200 flex items-center gap-1.5">
                    <Award className="w-3.5 h-3.5 text-indigo-400" />
                    Accreditations held ({accreditations.length})
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setAccreditations((prev) => [
                        ...prev,
                        { accreditationId: db.accreditations.find((a) => a.active && !prev.some((p) => p.accreditationId === a.id))?.id ?? "" },
                      ])
                    }
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" /> Add Accreditation
                  </button>
                </div>
                {accreditations.length === 0 && (
                  <p className="text-zinc-500">None recorded. Add the ones this contractor holds, with expiry dates.</p>
                )}
                {accreditations.map((h, i) => {
                  const setH = (patch: Partial<AccreditationHeld>) =>
                    setAccreditations((prev) => prev.map((x, j) => (j === i ? { ...x, ...patch } : x)));
                  return (
                    <div key={i} className="grid grid-cols-12 gap-2 items-center p-2.5 rounded-xl bg-zinc-950 border border-zinc-800/90">
                      <select
                        value={h.accreditationId}
                        onChange={(e) => setH({ accreditationId: e.target.value })}
                        className="col-span-3 h-8 px-2 rounded bg-zinc-900 border border-zinc-800 text-zinc-100"
                      >
                        <option value="">Choose…</option>
                        {db.accreditations
                          .filter((a) => a.active || a.id === h.accreditationId)
                          .map((a) => (
                            <option key={a.id} value={a.id}>
                              {a.name}
                            </option>
                          ))}
                      </select>
                      <div className="col-span-3 flex gap-1">
                        <input
                          placeholder="Body (A2LA…)"
                          title="Who granted it: A2LA, ANAB, PJLA…"
                          value={h.body ?? ""}
                          onChange={(e) => setH({ body: e.target.value || undefined })}
                          className="w-1/2 min-w-0 h-8 px-2 rounded bg-zinc-900 border border-zinc-800 text-zinc-200"
                        />
                        <input
                          placeholder="Cert number"
                          value={h.certNumber ?? ""}
                          onChange={(e) => setH({ certNumber: e.target.value || undefined })}
                          className="w-1/2 min-w-0 h-8 px-2 rounded bg-zinc-900 border border-zinc-800 font-mono text-zinc-200"
                        />
                      </div>
                      <input
                        type="date"
                        title="Expiry date"
                        value={h.expiryDate ?? ""}
                        onChange={(e) => setH({ expiryDate: e.target.value || undefined })}
                        className="col-span-2 h-8 px-2 rounded bg-zinc-900 border border-zinc-800 font-mono text-zinc-200"
                      />
                      <div className="col-span-3 min-w-0">
                        {accFiles[h.accreditationId] ? (
                          <PendingFileRow
                            file={accFiles[h.accreditationId]}
                            onRemove={() =>
                              setAccFiles((m) => {
                                const n = { ...m };
                                delete n[h.accreditationId];
                                return n;
                              })
                            }
                          />
                        ) : h.attachmentId && db.attachments.some((x) => x.id === h.attachmentId && x.active) ? (
                          <div className="h-8 px-2 flex items-center gap-2 rounded bg-zinc-900 border border-zinc-800">
                            <AttachmentLink attachment={db.attachments.find((x) => x.id === h.attachmentId)} />
                          </div>
                        ) : (
                          <FilePicker
                            compact
                            accept=".pdf,image/*"
                            label="Certificate"
                            hint={h.certFileName ?? ""}
                            onFiles={(f) => h.accreditationId && setAccFiles((m) => ({ ...m, [h.accreditationId]: f[0] }))}
                          />
                        )}
                      </div>
                      <div className="col-span-1 flex justify-end">
                        <button
                          type="button"
                          title="Remove from this contractor"
                          onClick={() => setAccreditations((prev) => prev.filter((_, j) => j !== i))}
                          className="p-1.5 text-zinc-500 hover:text-rose-400 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>

              <label className="flex items-center gap-2 text-zinc-400 cursor-pointer select-none">
                <input
                  type="checkbox"
                  className="accent-indigo-500"
                  checked={showInactiveRows}
                  onChange={(e) => setShowInactiveRows(e.target.checked)}
                />
                Show inactive sites and contacts
              </label>

              {/* Multiple Locations Builder */}
              <div className="space-y-2.5 pt-2 border-t border-zinc-800/80">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-zinc-200 flex items-center gap-1.5">
                    <MapPin className="w-3.5 h-3.5 text-indigo-400" />
                    Facility Locations ({locations.filter((l) => l.active).length})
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
                  {moveContactsFrom && (
                    <div className="p-3 rounded-xl border border-amber-500/40 bg-amber-500/5 space-y-2">
                      <p className="text-amber-200">
                        {contacts.filter((c) => c.active && c.locationId === moveContactsFrom).length} contact(s) use
                        this site. Where should they move?
                      </p>
                      <div className="flex gap-2">
                        <select
                          value={moveContactsTo}
                          onChange={(e) => setMoveContactsTo(e.target.value)}
                          className="h-8 px-2 rounded bg-zinc-900 border border-zinc-800 text-zinc-100"
                        >
                          <option value="ALL">All locations</option>
                          {locations
                            .filter((l) => l.active && l.id !== moveContactsFrom)
                            .map((l) => (
                              <option key={l.id} value={l.id}>
                                {l.label}
                              </option>
                            ))}
                        </select>
                        <button type="button" onClick={confirmMoveContacts} className="px-3 h-8 rounded bg-amber-600 hover:bg-amber-500 text-white cursor-pointer">
                          Move and mark site inactive
                        </button>
                        <button type="button" onClick={() => setMoveContactsFrom(null)} className="px-3 h-8 rounded text-zinc-300 hover:bg-zinc-800 cursor-pointer">
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}
                  {locations
                    .filter((loc) => loc.active || showInactiveRows)
                    .map((loc) => (
                    <div
                      key={loc.id}
                      className={`grid grid-cols-12 gap-2 items-center p-2.5 rounded-xl bg-zinc-950 border border-zinc-800/90 ${loc.active ? "" : "opacity-50"}`}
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
                        {loc.active ? (
                          <button
                            type="button"
                            title="Mark inactive"
                            onClick={() => removeLocation(loc.id)}
                            className="p-1.5 text-zinc-500 hover:text-rose-400 cursor-pointer"
                          >
                            <EyeOff className="w-3.5 h-3.5" />
                          </button>
                        ) : (
                          <button
                            type="button"
                            title="Make active again"
                            onClick={() => updateLocation(loc.id, "active", true)}
                            className="p-1.5 text-zinc-500 hover:text-emerald-400 cursor-pointer"
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                          </button>
                        )}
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
                    Role-Assigned Contacts ({contacts.filter((c) => c.active).length})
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
                  {contacts
                    .filter((c) => c.active || showInactiveRows)
                    .map((contact) => (
                    <div
                      key={contact.id}
                      className={`grid grid-cols-12 gap-2 items-center p-2.5 rounded-xl bg-zinc-950 border border-zinc-800/90 ${contact.active ? "" : "opacity-50"}`}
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
                          {locations
                            .filter((loc) => loc.active || loc.id === contact.locationId)
                            .map((loc) => (
                              <option key={loc.id} value={loc.id}>
                                {loc.label}
                              </option>
                            ))}
                        </select>
                      </div>
                      <div className="col-span-1 flex justify-end">
                        {contact.active ? (
                          <button
                            type="button"
                            title="Mark inactive"
                            onClick={() => removeContact(contact.id)}
                            className="p-1.5 text-zinc-500 hover:text-rose-400 cursor-pointer"
                          >
                            <EyeOff className="w-3.5 h-3.5" />
                          </button>
                        ) : (
                          <button
                            type="button"
                            title="Make active again"
                            onClick={() => setContacts((prev) => prev.map((c) => (c.id === contact.id ? { ...c, active: true } : c)))}
                            className="p-1.5 text-zinc-500 hover:text-emerald-400 cursor-pointer"
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                          </button>
                        )}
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
                  disabled={saving}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-lg font-medium bg-indigo-600 hover:bg-indigo-500 text-white cursor-pointer"
                >
                  <Save className="w-3.5 h-3.5" />
                  Save Contractor
                </motion.button>
              </div>
            </form>
    </Modal>
  );
}