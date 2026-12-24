import { useState, type ReactNode } from 'react';
import { Ellipsis, KeyRound, Plus } from 'lucide-react';
import type { ResolvedTheme, ThemePreference } from '@/theme/theme';
import { useTheme } from '@/theme/theme-context';
import { ThemeProvider } from '@/theme/ThemeProvider';
import {
  AddFilterButton,
  Button,
  CodeBlock,
  Combobox,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  Dot,
  EmptyState,
  FilterChip,
  Input,
  Kbd,
  Pill,
  ProgressBar,
  ProgressRing,
  ReleasePill,
  Search,
  SegmentedControl,
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
  SkeletonTable,
  STATUS_META,
  StatusBar,
  StatusPill,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Textarea,
  ToastProvider,
  UI_STATUSES,
  UiRoot,
  UsageMeter,
  useToast,
  type ComboboxOption,
} from '@/ui';

/**
 * /dev/ui: every v2 component in both themes side by side, mirroring the
 * `Main` artboard (design/export/design/artboards/Main.dc.html).
 *
 * DEV ONLY. App.tsx imports this lazily behind `import.meta.env.DEV`, so a
 * production build contains neither the route nor this file;
 * scripts/assert-production-build.mjs fails the build if either survives.
 */
export const DEV_UI_SENTINEL = 'locapush-dev-ui-gallery';

const TOKENS = [
  '--background',
  '--card',
  '--muted',
  '--subtle',
  '--border',
  '--border-strong',
  '--foreground',
  '--muted-foreground',
  '--faint',
  '--primary',
  '--primary-hover',
  '--primary-tint',
  '--destructive',
  '--success',
  '--warning',
  '--warning-tint',
];

const LOCALES: ComboboxOption[] = [
  { value: 'en', code: 'en', label: 'English' },
  { value: 'ar', code: 'ar', label: 'Arabic', badge: 'RTL' },
  { value: 'ar-EG', code: 'ar-EG', label: 'Arabic (Egypt)', badge: 'RTL' },
  { value: 'hy', code: 'hy', label: 'Armenian' },
  { value: 'de', code: 'de', label: 'German' },
  { value: 'he', code: 'he', label: 'Hebrew', badge: 'RTL' },
  { value: 'tr', code: 'tr', label: 'Turkish' },
];

const SNIPPETS = [
  {
    name: 'pubspec.yaml',
    code: 'dependencies:\n  locapush_flutter: ^1.4.0\n\n# Project ID\ntms:\n  project: vsr_8f2k1q',
  },
  {
    name: 'main.dart',
    code: "import 'package:locapush_flutter/locapush_flutter.dart';\n\nawait Locapush.init(project: 'vsr_8f2k1q');",
  },
];

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3">
      <h3 className="m-0 text-[16px] leading-6 font-semibold">{title}</h3>
      <div className="border-border bg-card rounded-card flex flex-col gap-4 border p-5">
        {children}
      </div>
    </section>
  );
}

function Row({ children }: { children: ReactNode }) {
  return <div className="flex flex-wrap items-center gap-2">{children}</div>;
}

function ToastDemo() {
  const { toast } = useToast();
  return (
    <Row>
      <Button
        onClick={() =>
          toast({
            title: '3 strings marked reviewed',
            action: { label: 'Undo', onClick: () => {} },
          })
        }
      >
        Success toast
      </Button>
      <Button
        onClick={() =>
          toast({
            tone: 'error',
            title: "Claude isn't connected, so plural strings stay in English.",
            description: 'Add an API key in Auto translation settings.',
          })
        }
      >
        Error toast
      </Button>
    </Row>
  );
}

function Gallery({ theme }: { theme: ResolvedTheme }) {
  const [locale, setLocale] = useState<string | null>('en');
  const [view, setView] = useState('table');
  const [status, setStatus] = useState('all');
  const [query, setQuery] = useState('');
  const [filters, setFilters] = useState([
    { field: 'Status', value: 'Auto translated' },
    { field: 'Tag', value: 'onboarding' },
  ]);

  return (
    <UiRoot theme={theme} className="flex min-w-0 flex-1 flex-col gap-8 p-8">
      <ToastProvider label={`Notifications, ${theme} theme`}>
        <h2 className="m-0 text-[20px] leading-7 font-semibold capitalize">{theme}</h2>

        <Section title="Color tokens">
          <div className="grid grid-cols-4 gap-3">
            {TOKENS.map((name) => (
              <div key={name} className="flex flex-col gap-1.5">
                <div
                  className="border-border-strong rounded-control h-11 border"
                  style={{ background: `var(${name})` }}
                />
                <span className="font-mono text-[12px] leading-4">{name}</span>
              </div>
            ))}
          </div>
        </Section>

        <Section title="Translation status">
          {UI_STATUSES.map((s) => (
            <div key={s} className="grid grid-cols-[180px_1fr_200px] items-center gap-4">
              <StatusPill status={s} />
              <span className="text-muted-foreground text-[13px]">{STATUS_META[s].meaning}</span>
              <span className="border-border rounded-control relative block border py-2 pr-3 pl-3.5 text-[13px]">
                <StatusBar status={s} />
                {STATUS_META[s].label}
              </span>
            </div>
          ))}
          <Row>
            <span className="text-[13px]">Dots only where actionable:</span>
            <Dot status="outdated" label="Source changed" size={8} />
            <Dot status="attention" label="Needs you" size={8} />
          </Row>
        </Section>

        <Section title="Type scale">
          <p className="m-0 text-[28px] leading-9 font-semibold tracking-[-0.02em]">
            Ship text without a release
          </p>
          <p className="m-0 text-[20px] leading-7 font-semibold">Page title · Keys</p>
          <p className="m-0 text-[16px] leading-6 font-semibold">Section title · Pending changes</p>
          <p className="m-0 text-[14px] leading-5">Body. 544 keys · 52 languages</p>
          <p className="m-0 text-[13px] leading-5">Table and dense UI. Signed in.</p>
          <p className="text-muted-foreground m-0 text-[12px] leading-4">
            Meta. Edited 2 days ago by Cem
          </p>
          <p className="m-0 font-mono text-[13px]">
            <span className="text-muted-foreground">auth.</span>email_in_use.error
          </p>
        </Section>

        <Section title="Buttons">
          <Row>
            <Button variant="primary">Publish</Button>
            <Button>Secondary</Button>
            <Button variant="ghost">Ghost</Button>
            <Button variant="destructive">Delete project</Button>
            <Button icon aria-label="More actions">
              <Ellipsis aria-hidden="true" />
            </Button>
          </Row>
          <Row>
            <Button size="sm">Small 28</Button>
            <Button>Medium 32</Button>
            <Button size="lg">Large 40</Button>
            <Button variant="primary" kbd="N">
              <Plus aria-hidden="true" />
              New key
            </Button>
          </Row>
          <Row>
            <Button variant="primary" disabled aria-describedby={`${theme}-publish-why`}>
              Publish
            </Button>
            <span id={`${theme}-publish-why`} className="text-muted-foreground text-[12px]">
              No changes since v8
            </span>
            <Kbd>⌘ K</Kbd>
            <Kbd>esc</Kbd>
          </Row>
        </Section>

        <Section title="Inputs and combobox">
          <div className="grid grid-cols-2 gap-5">
            <div className="flex flex-col gap-4">
              <label className="flex flex-col gap-1.5 text-[13px] font-medium">
                Project name
                <Input defaultValue="Cobalt" />
              </label>
              <label className="flex flex-col gap-1.5 text-[13px] font-medium">
                Key
                <Input mono defaultValue="auth.sign_in" />
              </label>
              <Search
                aria-label="Search keys and text"
                placeholder="Search keys and text"
                value={query}
                onValueChange={setQuery}
                shortcut="/"
              />
            </div>
            <div className="flex flex-col gap-4">
              <div className="flex flex-col gap-1.5">
                <span id={`${theme}-source-label`} className="text-[13px] font-medium">
                  Source language
                </span>
                <Combobox
                  aria-labelledby={`${theme}-source-label`}
                  options={LOCALES}
                  value={locale}
                  onValueChange={setLocale}
                  searchPlaceholder="Search languages"
                />
              </div>
              <label className="flex flex-col gap-1.5 text-[13px] font-medium">
                Description
                <Textarea defaultValue="Shown when the account already exists." />
              </label>
            </div>
          </div>
        </Section>

        <Section title="Pills and release status">
          <Row>
            <Pill>Neutral</Pill>
            <Pill tone="primary">Primary</Pill>
            <Pill tone="success">Success</Pill>
            <Pill tone="warning">Warning</Pill>
            <Pill tone="danger">Danger</Pill>
          </Row>
          <Row>
            <ReleasePill state="live">Live v8</ReleasePill>
            <ReleasePill state="pending">12 changes pending</ReleasePill>
            <ReleasePill state="draft">Draft</ReleasePill>
          </Row>
          <Row>
            <Pill appearance="outline">Flutter</Pill>
            <Pill appearance="dashed">React Native · Coming soon</Pill>
          </Row>
        </Section>

        <Section title="Segmented and filter bar">
          <Row>
            <SegmentedControl
              aria-label="View"
              options={[
                { value: 'table', label: 'Table' },
                { value: 'focus', label: 'Focus' },
              ]}
              value={view}
              onValueChange={setView}
            />
            <SegmentedControl
              aria-label="Status"
              options={[
                { value: 'all', label: 'All', count: 544 },
                { value: 'review', label: 'To review', count: 12 },
                { value: 'missing', label: 'Missing', count: 3 },
              ]}
              value={status}
              onValueChange={setStatus}
            />
          </Row>
          <Row>
            {filters.map((filter) => (
              <FilterChip
                key={filter.field}
                field={filter.field}
                value={filter.value}
                onRemove={() => setFilters((current) => current.filter((f) => f !== filter))}
              />
            ))}
            <AddFilterButton />
          </Row>
        </Section>

        <Section title="Progress and usage">
          <ProgressBar value={98} label="Turkish" showLabel />
          <ProgressBar value={46} label="Arabic" tone="warning" showLabel />
          <Row>
            <ProgressRing value={72} label="72 percent translated" />
            <ProgressRing value={97} size={40} label="97 percent translated" />
            <span className="text-muted-foreground text-[12px]">Ring 24 and 40</span>
          </Row>
          <UsageMeter label="Keys" value={544} limit={1000} />
          <UsageMeter
            label="Auto translation characters"
            value={86000}
            limit={100000}
            upgrade={
              <Button variant="link" size="sm" className="h-auto px-0">
                Upgrade
              </Button>
            }
          />
          <UsageMeter label="OTA requests" value={null} limit={10000} />
        </Section>

        <Section title="Overlays">
          <Row>
            <Dialog>
              <DialogTrigger asChild>
                <Button>Open dialog</Button>
              </DialogTrigger>
              <DialogContent>
                <DialogHeader>
                  <DialogTitle>Roll back to v6?</DialogTitle>
                  <DialogDescription>
                    We copy v6 forward as v9. Apps get it on next launch. v7 and v8 stay in history.
                  </DialogDescription>
                </DialogHeader>
                <label className="flex flex-col gap-1.5 text-[13px] font-medium">
                  Note (optional)
                  <Input defaultValue="Revert paywall copy test" />
                </label>
                <DialogFooter>
                  <DialogClose asChild>
                    <Button>Cancel</Button>
                  </DialogClose>
                  <DialogClose asChild>
                    <Button variant="primary">Roll back to v6</Button>
                  </DialogClose>
                </DialogFooter>
              </DialogContent>
            </Dialog>
            <Sheet>
              <SheetTrigger asChild>
                <Button>Open side sheet</Button>
              </SheetTrigger>
              <SheetContent>
                <SheetHeader>
                  <SheetDescription>Side sheet · 440px</SheetDescription>
                  <SheetTitle className="font-mono text-[13px] font-normal">
                    <span className="text-muted-foreground">credits.</span>remaining
                  </SheetTitle>
                </SheetHeader>
                <Tabs defaultValue="details" className="flex min-h-0 flex-1 flex-col">
                  <TabsList aria-label="Key sections">
                    <TabsTrigger value="details">Details</TabsTrigger>
                    <TabsTrigger value="history">History</TabsTrigger>
                  </TabsList>
                  <SheetBody>
                    <TabsContent value="details">Description, tags and values.</TabsContent>
                    <TabsContent value="history">Edited 2 days ago by Cem.</TabsContent>
                  </SheetBody>
                </Tabs>
                <SheetFooter>
                  <Button icon aria-label="More actions">
                    <Ellipsis aria-hidden="true" />
                  </Button>
                  <Button>Mark reviewed</Button>
                  <Button variant="primary">Save</Button>
                </SheetFooter>
              </SheetContent>
            </Sheet>
          </Row>
          <ToastDemo />
        </Section>

        <Section title="Empty state">
          <EmptyState
            bare
            headingLevel={4}
            icon={KeyRound}
            title="No strings yet"
            description="Bring your app's text in, or start by hand."
            actions={
              <>
                <Button variant="primary">Import file</Button>
                <Button>Add key</Button>
                <Button variant="link">Use sample project</Button>
              </>
            }
          />
        </Section>

        <Section title="Skeleton">
          <SkeletonTable label="Loading keys" rows={5} columns={3} />
        </Section>

        <Section title="Code block (dark in both themes)">
          <CodeBlock files={SNIPPETS} label="Setup files" />
        </Section>
      </ToastProvider>
    </UiRoot>
  );
}

function ThemeSwitch() {
  const { theme, resolvedTheme, setTheme } = useTheme();
  return (
    <UiRoot className="border-border flex items-center gap-4 border-b px-8 py-4">
      <h1 className="m-0 text-[20px] leading-7 font-semibold">Component gallery</h1>
      <span className="text-muted-foreground text-[13px]">
        Both themes are always shown. Your preference ({resolvedTheme}) drives this bar and{' '}
        <code className="font-mono">&lt;html data-theme&gt;</code>.
      </span>
      <SegmentedControl<ThemePreference>
        aria-label="Theme"
        className="ml-auto"
        options={[
          { value: 'light', label: 'Light' },
          { value: 'dark', label: 'Dark' },
          { value: 'system', label: 'System' },
        ]}
        value={theme}
        onValueChange={setTheme}
      />
    </UiRoot>
  );
}

export default function DevUiScreen() {
  return (
    <ThemeProvider>
      <div data-dev-gallery={DEV_UI_SENTINEL} className="min-h-screen">
        <ThemeSwitch />
        <main className="flex">
          <Gallery theme="light" />
          <Gallery theme="dark" />
        </main>
      </div>
    </ThemeProvider>
  );
}
