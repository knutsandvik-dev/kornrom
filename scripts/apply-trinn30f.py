#!/usr/bin/env python3
"""Trinn 30F: Z triggers RAW detail and repeated clicks share one in-flight load.
Requires 30E. Atomic, idempotent; makes .for-trinn30f backup.
"""
from pathlib import Path
import shutil,sys
p=Path(__file__).resolve().parent.parent/'src/develop/editor.ts'
if not p.exists():sys.exit('FEIL: src/develop/editor.ts finnes ikke')
s=p.read_text(encoding='utf-8')
if 'TRINN30F_Z_DETAIL' in s:
 print('Trinn 30F er allerede installert');sys.exit(0)
a='''        this.viewport.toggleFit(c.x, c.y);
        break;'''
b='''        this.viewport.toggleFit(c.x, c.y);
        // TRINN30F_Z_DETAIL: same high-resolution RAW preview as 100% button.
        if (this.viewport.scale > this.viewport.fitScale * 1.2) void this.loadRawDetail();
        break;'''
# Avoid guessing viewport.fitScale API: use zoom toggle state via existing viewport properties only if available.
# Instead unconditional detail request on Z; loadRawDetail itself skips non-RAW and already-detailed images.
b='''        this.viewport.toggleFit(c.x, c.y);
        // TRINN30F_Z_DETAIL: Z requests the same detailed RAW preview as 100% button.
        void this.loadRawDetail();
        break;'''
anchor='''  private async loadRawDetail(): Promise<void> {'''
start='''    const file = this.file;'''
if s.count(a)!=1 or anchor not in s or s.count('void this.loadRawDetail();')<1:
 sys.exit('AVBRUTT: Trinn 30E eller Z-handler er ikke som forventet. Ingen filer endret.')
s=s.replace(a,b,1)
# Prevent duplicate parallel decode requests from Z and 100% click.
s=s.replace(anchor,'''  private rawDetailInFlight = false;
  private async loadRawDetail(): Promise<void> {
    if (this.rawDetailInFlight) return;''',1)
# Wrap asynchronous load in a finally block without modifying existing catch branch.
old='''    } catch (err) {
      if (token === this.loadToken) this.cb.onStatus(`Kunne ikke laste detaljvisning: ${errorText(err)}`, true);
    }
  }'''
new='''    } catch (err) {
      if (token === this.loadToken) this.cb.onStatus(`Kunne ikke laste detaljvisning: ${errorText(err)}`, true);
    } finally {
      this.rawDetailInFlight = false;
    }
  }'''
if old not in s:sys.exit('AVBRUTT: catch-blokken i 30E avviker. Ingen filer endret.')
s=s.replace(old,new,1)
# Set in-flight only after all early returns, immediately before status message.
needle='''    this.cb.onStatus("Laster detaljvisning for RAW …");'''
if needle not in s:sys.exit('AVBRUTT: finner ikke statusmarkør. Ingen filer endret.')
s=s.replace(needle,'''    this.rawDetailInFlight = true;
'''+needle,1)
backup=p.with_name(p.name+'.for-trinn30f')
if not backup.exists():shutil.copy2(p,backup)
p.write_text(s,encoding='utf-8')
print('Oppdatert editor.ts. Z laster detaljvisning; samtidige forespørsler begrenses.')
