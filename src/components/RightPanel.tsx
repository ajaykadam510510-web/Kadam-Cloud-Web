import { FormEvent, useState } from 'react';
import {
  BookUser,
  Check,
  Copy,
  ExternalLink,
  FileText,
  MessageSquare,
  Plus,
  Share2,
  ShieldCheck,
  Trash2,
  UserPlus,
  X,
} from 'lucide-react';
import {
  AppPage,
  CloudContact,
  CloudNote,
  NotificationItem,
  UserProfile,
} from '../types/cloud';
import { cloudClient } from '../lib/cloudClient';
import { formatDateTime } from '../lib/format';

export type RightPanelKind = 'contacts' | 'notes' | null;

interface RightPanelProps {
  panel: RightPanelKind;
  profile: UserProfile;
  notifications: NotificationItem[];
  onClose: () => void;
  onNavigate: (page: AppPage) => void;
  onProfileUpdated: (profile: UserProfile) => void;
}

export function RightPanel({
  panel,
  profile,
  notifications,
  onClose,
  onNavigate,
  onProfileUpdated,
}: RightPanelProps) {
  const [notesTab, setNotesTab] = useState<'notes' | 'activity'>('notes');
  const [addingContact, setAddingContact] = useState(false);
  const [contactName, setContactName] = useState('');
  const [contactEmail, setContactEmail] = useState('');
  const [savingContact, setSavingContact] = useState(false);

  const [composingNote, setComposingNote] = useState(false);
  const [noteText, setNoteText] = useState('');
  const [savingNote, setSavingNote] = useState(false);

  const [copiedNotice, setCopiedNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  if (!panel) return null;

  const contacts = profile.preferences?.contacts || [];
  const notes = profile.preferences?.notes || [];
  const qrToken = profile.preferences?.qrToken || profile.id.replace(/-/g, '').slice(0, 12);
  const inviteLink = `${window.location.origin}/?connect=${qrToken}`;
  const presenceStatus = profile.preferences?.presenceStatus ?? 'online';
  const notesListView = profile.preferences?.notesListView ?? 'preview';
  const enableLinkPreviews = profile.preferences?.enableLinkPreviews ?? true;
  const contactVerification = profile.preferences?.contactVerification ?? false;

  const statusMeta: Record<
    'online' | 'away' | 'busy' | 'offline',
    { label: string; dot: string }
  > = {
    online: { label: 'Online', dot: 'bg-[#16C79A]' },
    away: { label: 'Away', dot: 'bg-[#F5A623]' },
    busy: { label: 'Busy', dot: 'bg-[#EF4444]' },
    offline: { label: 'Offline', dot: 'bg-[#737373]' },
  };

  const flashNotice = (msg: string) => {
    setCopiedNotice(msg);
    setTimeout(() => setCopiedNotice(null), 2000);
  };

  const handleCopyInvite = async () => {
    try {
      await navigator.clipboard.writeText(inviteLink);
      flashNotice('Invite link copied');
    } catch {
      setErrorMsg('Unable to copy invite link');
    }
  };

  const handleAddContact = async (e: FormEvent) => {
    e.preventDefault();
    if (!contactName.trim() || !contactEmail.trim()) return;
    setSavingContact(true);
    setErrorMsg(null);
    try {
      const nextContact: CloudContact = {
        id: crypto.randomUUID(),
        name: contactName.trim(),
        email: contactEmail.trim(),
        createdAt: new Date().toISOString(),
      };
      const updated = await cloudClient.updatePreferences(
        profile.id,
        { contacts: [nextContact, ...contacts] },
        profile.email
      );
      onProfileUpdated(updated);
      setContactName('');
      setContactEmail('');
      setAddingContact(false);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to save contact');
    } finally {
      setSavingContact(false);
    }
  };

  const handleRemoveContact = async (id: string) => {
    setErrorMsg(null);
    try {
      const updated = await cloudClient.updatePreferences(
        profile.id,
        { contacts: contacts.filter((c) => c.id !== id) },
        profile.email
      );
      onProfileUpdated(updated);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to remove contact');
    }
  };

  const handleSaveNote = async (e: FormEvent) => {
    e.preventDefault();
    if (!noteText.trim()) return;
    setSavingNote(true);
    setErrorMsg(null);
    try {
      const nextNote: CloudNote = {
        id: crypto.randomUUID(),
        text: noteText.trim(),
        createdAt: new Date().toISOString(),
      };
      const updated = await cloudClient.updatePreferences(
        profile.id,
        { notes: [nextNote, ...notes] },
        profile.email
      );
      onProfileUpdated(updated);
      setNoteText('');
      setComposingNote(false);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to save note');
    } finally {
      setSavingNote(false);
    }
  };

  const handleDeleteNote = async (id: string) => {
    setErrorMsg(null);
    try {
      const updated = await cloudClient.updatePreferences(
        profile.id,
        { notes: notes.filter((n) => n.id !== id) },
        profile.email
      );
      onProfileUpdated(updated);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to delete note');
    }
  };

  const content = (
    <aside className="w-[min(100vw,340px)] sm:w-[332px] h-full bg-[#191919] border-l border-[#2B2B2B] flex flex-col shrink-0">
      {/* Header */}
      <div className="px-5 pt-4 pb-3 flex items-center justify-between shrink-0">
        <div className="flex items-center gap-2.5">
          <h2 className="text-[18px] font-bold text-white">
            {panel === 'contacts' ? 'Contacts' : 'Notes'}
          </h2>
          <span
            title={`Status: ${statusMeta[presenceStatus].label}`}
            className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-[#242424] border border-[#323232] text-[11px] text-[#CFCFCF]"
          >
            <span className={`w-2 h-2 rounded-full ${statusMeta[presenceStatus].dot}`} />
            <span>{statusMeta[presenceStatus].label}</span>
          </span>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => onNavigate(panel === 'contacts' ? 'profile' : 'shared')}
            title={panel === 'contacts' ? 'Open Profile' : 'Open Shared files'}
            aria-label={panel === 'contacts' ? 'Open Profile' : 'Open Shared files'}
            className="p-1.5 text-[#A3A3A3] hover:text-white rounded hover:bg-[#262626] transition-colors"
          >
            <ExternalLink size={16} />
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close panel"
            className="p-1.5 text-[#A3A3A3] hover:text-white rounded hover:bg-[#262626] transition-colors"
          >
            <X size={18} />
          </button>
        </div>
      </div>

      {errorMsg && (
        <div className="mx-4 mb-2 px-3 py-2 rounded-[4px] bg-[#D91B23]/15 border border-[#D91B23]/40 text-[#FCA5A5] text-[12px]">
          {errorMsg}
        </div>
      )}

      {copiedNotice && (
        <div className="mx-4 mb-2 px-3 py-2 rounded-[4px] bg-[#16C79A]/15 border border-[#16C79A]/40 text-[#17C9A5] text-[12px] flex items-center gap-1.5">
          <Check size={13} />
          <span>{copiedNotice}</span>
        </div>
      )}

      {/* CONTACTS PANEL */}
      {panel === 'contacts' && (
        <div className="flex-1 flex flex-col min-h-0">
          {addingContact && (
            <form
              onSubmit={handleAddContact}
              className="mx-4 mb-3 p-3.5 rounded-[6px] bg-[#222222] border border-[#323232] space-y-3"
            >
              <p className="text-[13px] font-semibold text-white">New contact</p>
              <input
                type="text"
                required
                placeholder="Full name"
                value={contactName}
                onChange={(e) => setContactName(e.target.value)}
                className="w-full h-[34px] px-2.5 bg-[#141414] border border-[#383838] focus:border-white rounded-[4px] text-[13px] text-white placeholder-[#777777] outline-none"
              />
              <input
                type="email"
                required
                placeholder="Email address"
                value={contactEmail}
                onChange={(e) => setContactEmail(e.target.value)}
                className="w-full h-[34px] px-2.5 bg-[#141414] border border-[#383838] focus:border-white rounded-[4px] text-[13px] text-white placeholder-[#777777] outline-none"
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setAddingContact(false)}
                  className="h-[32px] px-3 rounded-[4px] bg-[#2D2D2D] hover:bg-[#3A3A3A] text-white text-[12.5px]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingContact}
                  className="h-[32px] px-3 rounded-[4px] bg-white hover:bg-[#E5E5E5] text-[#141414] text-[12.5px] font-semibold disabled:opacity-50"
                >
                  {savingContact ? 'Saving...' : 'Save'}
                </button>
              </div>
            </form>
          )}

          {contacts.length === 0 && !addingContact ? (
            <div className="flex-1 px-6 flex flex-col items-center justify-center text-center">
              <div className="w-16 h-16 rounded-2xl bg-[#242424] border border-[#333333] flex items-center justify-center mb-5 text-[#F5A623]">
                <BookUser size={30} />
              </div>
              <h3 className="text-[16px] font-bold text-white leading-snug max-w-[210px]">
                You don&apos;t have any contacts yet
              </h3>
              <p className="text-[13px] text-[#8E8E8E] mt-2 leading-relaxed max-w-[235px]">
                Add your friends and family to quickly share folders and files in Kadam Cloud.
              </p>
              <button
                type="button"
                onClick={() => setAddingContact(true)}
                className="mt-6 h-[40px] px-6 rounded-[4px] bg-white hover:bg-[#E5E5E5] text-[#141414] text-[13.5px] font-semibold inline-flex items-center gap-2 transition-colors"
              >
                <Plus size={16} />
                <span>Add contact</span>
              </button>
            </div>
          ) : (
            <div className="flex-1 overflow-y-auto px-4 pb-4 space-y-2">
              {!addingContact && (
                <button
                  type="button"
                  onClick={() => setAddingContact(true)}
                  className="w-full h-[38px] mb-2 rounded-[4px] bg-white hover:bg-[#E5E5E5] text-[#141414] text-[13px] font-semibold inline-flex items-center justify-center gap-2 transition-colors"
                >
                  <Plus size={15} />
                  <span>Add contact</span>
                </button>
              )}

              {contacts.map((c) => {
                const cInitials = c.name
                  .split(/\s+/)
                  .map((s) => s[0])
                  .join('')
                  .slice(0, 2)
                  .toUpperCase();
                return (
                  <div
                    key={c.id}
                    className="p-3 rounded-[6px] bg-[#212121] border border-[#2D2D2D] flex items-center gap-3"
                  >
                    <div className="w-9 h-9 rounded-full bg-[#333333] text-white text-[12px] font-bold flex items-center justify-center shrink-0">
                      {cInitials}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <p className="text-[13.5px] font-semibold text-white truncate">{c.name}</p>
                        {contactVerification && (
                          <span title="Contact verification enabled">
                            <ShieldCheck size={13} className="text-[#16C79A] shrink-0" />
                          </span>
                        )}
                      </div>
                      <p className="text-[12px] text-[#9A9A9A] truncate">{c.email}</p>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          handleCopyInvite();
                        }}
                        title="Copy invite link"
                        className="p-1.5 text-[#A3A3A3] hover:text-white rounded hover:bg-[#2E2E2E]"
                      >
                        <Share2 size={14} />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleRemoveContact(c.id)}
                        title="Remove contact"
                        className="p-1.5 text-[#A3A3A3] hover:text-[#EF4444] rounded hover:bg-[#2E2E2E]"
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* NOTES / CHAT PANEL */}
      {panel === 'notes' && (
        <div className="flex-1 flex flex-col min-h-0">
          {/* Tabs with Crimson Active Indicator */}
          <div className="grid grid-cols-2 border-b border-[#2B2B2B] shrink-0">
            <button
              type="button"
              onClick={() => setNotesTab('notes')}
              className={`py-2.5 text-[13.5px] font-medium border-b-2 transition-colors ${
                notesTab === 'notes'
                  ? 'border-[#D91B23] text-white'
                  : 'border-transparent text-[#8E8E8E] hover:text-white'
              }`}
            >
              Notes
            </button>
            <button
              type="button"
              onClick={() => setNotesTab('activity')}
              className={`py-2.5 text-[13.5px] font-medium border-b-2 transition-colors ${
                notesTab === 'activity'
                  ? 'border-[#D91B23] text-white'
                  : 'border-transparent text-[#8E8E8E] hover:text-white'
              }`}
            >
              Activity
            </button>
          </div>

          {notesTab === 'notes' ? (
            <div className="flex-1 flex flex-col min-h-0">
              {composingNote && (
                <form
                  onSubmit={handleSaveNote}
                  className="m-4 p-3 rounded-[6px] bg-[#222222] border border-[#323232] space-y-2.5 shrink-0"
                >
                  <textarea
                    rows={3}
                    required
                    placeholder="Write a personal cloud note..."
                    value={noteText}
                    onChange={(e) => setNoteText(e.target.value)}
                    className="w-full p-2.5 bg-[#141414] border border-[#383838] focus:border-white rounded-[4px] text-[13px] text-white placeholder-[#777777] outline-none resize-none"
                  />
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setComposingNote(false)}
                      className="h-[32px] px-3 rounded-[4px] bg-[#2D2D2D] hover:bg-[#3A3A3A] text-white text-[12.5px]"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={savingNote}
                      className="h-[32px] px-3 rounded-[4px] bg-white hover:bg-[#E5E5E5] text-[#141414] text-[12.5px] font-semibold disabled:opacity-50"
                    >
                      {savingNote ? 'Saving...' : 'Save note'}
                    </button>
                  </div>
                </form>
              )}

              {notes.length === 0 && !composingNote ? (
                <div className="flex-1 px-6 flex flex-col items-center justify-center text-center">
                  <div className="relative w-16 h-16 rounded-full bg-[#242424] border border-[#333333] flex items-center justify-center mb-5 text-[#9E9E9E]">
                    <MessageSquare size={28} />
                    <span className="absolute -bottom-0.5 -right-0.5 w-6 h-6 rounded-full bg-[#D91B23] text-white flex items-center justify-center">
                      <FileText size={12} />
                    </span>
                  </div>
                  <h3 className="text-[16px] font-bold text-white">Say it in private</h3>
                  <p className="text-[13px] text-[#8E8E8E] mt-2 leading-relaxed max-w-[235px]">
                    Keep personal drive notes or invite someone to view your shared profile link.
                  </p>
                  <div className="mt-5 space-y-2.5 w-full max-w-[196px]">
                    <button
                      type="button"
                      onClick={handleCopyInvite}
                      className="w-full h-[40px] px-4 rounded-[4px] bg-white hover:bg-[#E5E5E5] text-[#141414] text-[13.5px] font-semibold inline-flex items-center justify-center gap-2 transition-colors"
                    >
                      <UserPlus size={16} />
                      <span>Invite a friend</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setComposingNote(true)}
                      className="w-full h-[40px] px-4 rounded-[4px] border border-[#525252] hover:bg-[#262626] text-white text-[13.5px] font-medium inline-flex items-center justify-center gap-2 transition-colors"
                    >
                      <FileText size={16} />
                      <span>Note to self</span>
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex-1 overflow-y-auto px-4 py-3 space-y-2.5">
                  {notes.map((n) => {
                    const urlMatch = enableLinkPreviews ? n.text.match(/https?:\/\/[^\s]+/i) : null;
                    return (
                      <div
                        key={n.id}
                        className="p-3 rounded-[6px] bg-[#212121] border border-[#2D2D2D] group"
                      >
                        <p
                          className={`text-[13px] text-[#EFEFEF] break-words ${
                            notesListView === 'compact'
                              ? 'truncate'
                              : 'whitespace-pre-wrap'
                          }`}
                        >
                          {n.text}
                        </p>
                        {urlMatch && notesListView === 'preview' && (
                          <a
                            href={urlMatch[0]}
                            target="_blank"
                            rel="noreferrer"
                            className="mt-2 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[4px] bg-[#181818] border border-[#333333] text-[11.5px] text-[#38BDF8] hover:underline max-w-full truncate"
                          >
                            <ExternalLink size={11} className="shrink-0" />
                            <span className="truncate">{urlMatch[0]}</span>
                          </a>
                        )}
                        <div className="mt-2 flex items-center justify-between text-[11px] text-[#8A8A8A]">
                          <span className="tabular-nums">{formatDateTime(n.createdAt)}</span>
                          <button
                            type="button"
                            onClick={() => handleDeleteNote(n.id)}
                            aria-label="Delete note"
                            className="text-[#8A8A8A] hover:text-[#EF4444] p-0.5"
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              <div className="p-4 border-t border-[#262626] shrink-0 flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setComposingNote(true)}
                  className="flex-1 h-[40px] rounded-[4px] bg-[#262626] hover:bg-[#323232] text-[#E5E5E5] text-[13.5px] font-medium inline-flex items-center justify-center gap-2 transition-colors"
                >
                  <Plus size={16} />
                  <span>New note</span>
                </button>
                <button
                  type="button"
                  onClick={handleCopyInvite}
                  title="Copy invite link"
                  aria-label="Copy invite link"
                  className="h-[40px] px-3 rounded-[4px] bg-[#262626] hover:bg-[#323232] text-[#E5E5E5] inline-flex items-center justify-center transition-colors"
                >
                  <Copy size={15} />
                </button>
              </div>
            </div>
          ) : (
            <div className="flex-1 overflow-y-auto divide-y divide-[#242424]">
              {notifications.length === 0 ? (
                <p className="px-5 py-10 text-center text-[13px] text-[#888888]">
                  No recent file or share activity yet.
                </p>
              ) : (
                notifications.map((n) => (
                  <div key={n.id} className="px-4 py-3 hover:bg-[#222222]">
                    <p className="text-[13px] text-white truncate">{n.title}</p>
                    <p className="text-[11.5px] text-[#8A8A8A] mt-0.5 flex items-center justify-between gap-2">
                      <span className="truncate">{n.detail}</span>
                      <span className="tabular-nums shrink-0">{formatDateTime(n.createdAt)}</span>
                    </p>
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      )}
    </aside>
  );

  return (
    <>
      <div className="hidden lg:flex h-full shrink-0">{content}</div>
      <div className="fixed inset-0 z-50 flex justify-end lg:hidden">
        <div className="fixed inset-0 bg-black/60" onClick={onClose} aria-hidden="true" />
        <div className="relative z-10 h-full">{content}</div>
      </div>
    </>
  );
}
