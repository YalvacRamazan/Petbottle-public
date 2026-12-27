import React, { memo, useState, useRef, useEffect, useCallback } from 'react';
import { Share2, ShieldAlert, CheckCircle2, Copy, Trash2, Smartphone, Monitor } from 'lucide-react';
import { open, save } from '@tauri-apps/plugin-dialog';
import { readFile, writeFile, stat } from '@tauri-apps/plugin-fs';
import * as signalR from '@microsoft/signalr';
import { waitForBufferDrain } from './utils/editorHelpers';

// Güvenli formatların Hex (Magic Number) başlangıç değerleri
const SAFE_FORMATS: Record<string, string> = {
  "89504E47": "image/png",
  "FFD8FF": "image/jpeg",
  "25504446": "application/pdf",
  "504B0304": "application/zip", // DOCX, XLSX vb. zip tabanlıdır
};

const MAX_FILE_SIZE = 100 * 1024 * 1024; // 100 MB Sınır
const MAX_LOG_ENTRIES = 200;

export const Paylas: React.FC = memo(() => {
  const [connectionId, setConnectionId] = useState<string>('');
  const [peerId, setPeerId] = useState<string>('');
  const [status, setStatus] = useState<'Boşta' | 'Bağlanıyor' | 'Bağlandı' | 'Hata'>('Boşta');
  const [logs, setLogs] = useState<string[]>([]);
  const [receivedFile, setReceivedFile] = useState<{ name: string; size: number; data: Uint8Array | null } | null>(null);

  const isMountedRef = useRef(true);

  const addLog = useCallback((msg: string) => {
    if (!isMountedRef.current) return;
    const entry = `[${new Date().toLocaleTimeString()}] ${msg}`;
    setLogs((prev) =>
      prev.length >= MAX_LOG_ENTRIES
        ? [...prev.slice(-(MAX_LOG_ENTRIES - 1)), entry]
        : [...prev, entry]
    );
  }, []);

  // WebRTC referansları
  const peerConnection = useRef<RTCPeerConnection | null>(null);
  const dataChannel = useRef<RTCDataChannel | null>(null);

  // Dosya Alım State'leri için Referanslar
  const receivingFileMeta = useRef<{ name: string; size: number; received: number } | null>(null);
  const receivedChunks = useRef<Uint8Array[]>([]);

  const peerIdRef = useRef(peerId);
  const connectionIdRef = useRef(connectionId);
  peerIdRef.current = peerId;
  connectionIdRef.current = connectionId;

  const resetReceiveBuffers = useCallback(() => {
    receivingFileMeta.current = null;
    receivedChunks.current = [];
  }, []);

  // SignalR Bağlantısı referansı
  const hubConnection = useRef<signalR.HubConnection | null>(null);

  const cleanupConnections = useCallback(() => {
    resetReceiveBuffers();

    if (dataChannel.current) {
      const ch = dataChannel.current;
      ch.onopen = null;
      ch.onclose = null;
      ch.onmessage = null;
      ch.close();
      dataChannel.current = null;
    }

    if (peerConnection.current) {
      const pc = peerConnection.current;
      pc.onicecandidate = null;
      pc.ondatachannel = null;
      pc.close();
      peerConnection.current = null;
    }

    if (hubConnection.current) {
      const conn = hubConnection.current;
      hubConnection.current = null;
      conn.off("ReceiveOffer");
      conn.off("ReceiveAnswer");
      conn.off("ReceiveIceCandidate");
      conn.stop().catch(() => {});
    }
  }, [resetReceiveBuffers]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      cleanupConnections();
    };
  }, [cleanupConnections]);

  const connectSignalR = async (): Promise<signalR.HubConnection> => {
    if (hubConnection.current?.state === signalR.HubConnectionState.Connected) {
      return hubConnection.current;
    }

    // Varsayılan P2P sinyal sunucusu adresi, ortam değişkeninden alınabilir
    const url = import.meta.env.VITE_SIGNALR_URL || 'http://localhost:5000/signalHub';
    const conn = new signalR.HubConnectionBuilder()
      .withUrl(url)
      .withAutomaticReconnect()
      .build();

    conn.on("ReceiveOffer", async (offer, senderId) => {
      addLog(`Teklif (Offer) alındı...`);
      await peerConnection.current?.setRemoteDescription(new RTCSessionDescription(offer));
      const answer = await peerConnection.current?.createAnswer();
      if (answer) {
        await peerConnection.current?.setLocalDescription(answer);
        const targetId = senderId || peerIdRef.current || connectionIdRef.current;
        if (targetId) {
          await conn.invoke("SendAnswer", targetId, answer);
        }
      }
    });

    conn.on("ReceiveAnswer", async (answer) => {
      addLog(`Cevap (Answer) alındı. Bağlantı kuruluyor...`);
      await peerConnection.current?.setRemoteDescription(new RTCSessionDescription(answer));
    });

    conn.on("ReceiveIceCandidate", async (candidate) => {
      try {
        if (candidate) {
          await peerConnection.current?.addIceCandidate(new RTCIceCandidate(candidate));
        }
      } catch (err) {
        console.error("ICE adayı eklenemedi:", err);
      }
    });

    // Assign ref BEFORE awaiting start() so unmount during handshake still stops & cleans up conn
    hubConnection.current = conn;
    await conn.start();

    if (!isMountedRef.current || hubConnection.current !== conn) {
      conn.off("ReceiveOffer");
      conn.off("ReceiveAnswer");
      conn.off("ReceiveIceCandidate");
      conn.stop().catch(() => {});
      throw new Error("Bağlantı bileşen kapatıldığı için iptal edildi.");
    }

    return conn;
  };

  const setupDataChannel = (channel: RTCDataChannel) => {
    channel.binaryType = 'arraybuffer';

    channel.onopen = () => {
      if (!isMountedRef.current) return;
      addLog('WebRTC Veri Kanalı Açıldı! Güvenli Aktarım Hazır.');
      setStatus('Bağlandı');
    };
    channel.onclose = () => {
      resetReceiveBuffers();
      if (!isMountedRef.current) return;
      addLog('WebRTC Kanalı Kapandı.');
      setStatus('Boşta');
    };

    channel.onmessage = (event) => {
      if (!isMountedRef.current) return;
      // 1. Durum: Meta Veri (JSON gelirse)
      if (typeof event.data === 'string') {
        try {
          const msg = JSON.parse(event.data);
          if (msg.type === 'file-meta') {
            const size = msg.size;
            if (!Number.isSafeInteger(size) || size <= 0) {
              addLog('GÜVENLİK İHLALİ: Geçersiz dosya boyutu bildirildi. Kanal kapatılıyor.');
              channel.close();
              return;
            }
            // DOSYA BOYUT SINIRI KONTROLÜ (SECURITY.MD)
            if (size > MAX_FILE_SIZE) {
              addLog(`GÜVENLİK İHLALİ: Dosya boyutu limiti aştı! (${size} > ${MAX_FILE_SIZE}). Kanal kapatılıyor.`);
              channel.close();
              return;
            }
            // Karşı tarafın gönderdiği adı yol bileşenlerinden arındır (kaydetme diyaloğu için)
            const name = String(msg.name ?? '').split(/[/\\]/).pop()?.replace(/^\.+/, '') || 'dosya';
            receivingFileMeta.current = { name, size, received: 0 };
            receivedChunks.current = [];
            setReceivedFile({ name, size, data: null });
            addLog(`Dosya transferi başlatıldı: ${name} (${(size / 1024).toFixed(2)} KB)`);
          }
        } catch (e) {
          console.error("Bilinmeyen mesaj formatı", e);
        }
      }
      // 2. Durum: Binary Veri (Dosya Parçaları geliyorsa)
      else if (event.data instanceof ArrayBuffer) {
        if (!receivingFileMeta.current) return;

        const chunk = new Uint8Array(event.data);

        // İLK CHUNK İÇİN MAGIC NUMBER KONTROLÜ (SECURITY.MD)
        if (receivedChunks.current.length === 0) {
          let hexString = "";
          for (let i = 0; i < Math.min(4, chunk.length); i++) {
            hexString += chunk[i].toString(16).padStart(2, '0').toUpperCase();
          }

          let isSafe = false;
          for (const hex of Object.keys(SAFE_FORMATS)) {
            if (hexString.startsWith(hex)) {
              isSafe = true;
              break;
            }
          }

          if (!isSafe) {
            addLog(`GÜVENLİK İHLALİ: Şüpheli dosya tipi tespit edildi (Hex: ${hexString}). Aktarım reddedildi!`);
            resetReceiveBuffers();
            channel.close();
            return;
          }
        }

        // PARÇALARI BİRLEŞTİR
        receivedChunks.current.push(chunk);
        receivingFileMeta.current.received += chunk.byteLength;

        // BUFFER OVERFLOW KORUMASI
        if (receivingFileMeta.current.received > receivingFileMeta.current.size || receivingFileMeta.current.received > MAX_FILE_SIZE) {
          addLog("GÜVENLİK İHLALİ: Beklenenden fazla veri alındı (Overflow). Aktarım iptal edildi!");
          resetReceiveBuffers();
          channel.close();
          return;
        }

        // DOSYA TAMAMLANDI MI?
        if (receivingFileMeta.current.received === receivingFileMeta.current.size) {
          addLog(`Dosya başarıyla alındı: ${receivingFileMeta.current.name}. Doğrulanıyor...`);

          const totalLength = receivedChunks.current.reduce((acc, val) => acc + val.length, 0);
          const combined = new Uint8Array(totalLength);
          let offset = 0;
          for (const arr of receivedChunks.current) {
            combined.set(arr, offset);
            offset += arr.length;
          }

          setReceivedFile({
            name: receivingFileMeta.current.name,
            size: receivingFileMeta.current.size,
            data: combined
          });

          resetReceiveBuffers();
        }
      }
    };
  };

  const handleCreateConnection = async () => {
    setStatus('Bağlanıyor');
    addLog('Yeni bir P2P bağlantı odası oluşturuluyor...');

    try {
      const conn = await connectSignalR();
      const roomBytes = crypto.getRandomValues(new Uint8Array(6));
      const mockId = Array.from(roomBytes, (b) => (b % 36).toString(36)).join('').toUpperCase();
      await conn.invoke("CreateRoom", mockId);
      if (!isMountedRef.current) return;
      setConnectionId(mockId);
      addLog(`Bağlantı oluşturuldu. Oda Kodu: ${mockId}`);

      const configuration = { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] };
      peerConnection.current = new RTCPeerConnection(configuration);

      dataChannel.current = peerConnection.current.createDataChannel('fileTransfer');
      setupDataChannel(dataChannel.current);

      peerConnection.current.onicecandidate = (event) => {
        if (event.candidate) {
          conn.invoke("SendIceCandidate", mockId, event.candidate).catch(console.error);
        }
      };

      const offer = await peerConnection.current.createOffer();
      await peerConnection.current.setLocalDescription(offer);

      await conn.invoke("SendOffer", mockId, offer);
      addLog('Teklif gönderildi. Karşı tarafın odaya katılması bekleniyor...');
    } catch (err) {
      cleanupConnections();
      if (!isMountedRef.current) return;
      addLog(`Hata: ${err}`);
      setStatus('Hata');
      setConnectionId('');
    }
  };

  const handleJoinConnection = async () => {
    if (!peerId) {
      addLog('Lütfen geçerli bir kod girin.');
      return;
    }
    setStatus('Bağlanıyor');
    addLog(`${peerId} kodlu odaya katılındı...`);

    try {
      const conn = await connectSignalR();

      const configuration = { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] };
      peerConnection.current = new RTCPeerConnection(configuration);

      peerConnection.current.ondatachannel = (event) => {
        dataChannel.current = event.channel;
        setupDataChannel(dataChannel.current);
      };

      peerConnection.current.onicecandidate = (event) => {
        if (event.candidate) {
          conn.invoke("SendIceCandidate", peerId, event.candidate).catch(console.error);
        }
      };

      await conn.invoke("JoinRoom", peerId);
      addLog('Odaya katılındı, veri kanalı bekleniyor...');
    } catch (err) {
      cleanupConnections();
      if (!isMountedRef.current) return;
      addLog(`Katılma Hatası: ${err}`);
      setStatus('Hata');
    }
  };

  const handleSelectAndSendFile = async () => {
    if (!dataChannel.current || dataChannel.current.readyState !== 'open') {
      addLog('Hata: WebRTC veri kanalı açık (open) değil!');
      return;
    }
    try {
      const selected = await open({ multiple: false });
      if (selected && typeof selected === 'string') {
        const fileName = selected.split(/[/\\]/).pop() || 'dosya';

        // Check file size via stat before loading full bytes into RAM
        try {
          const info = await stat(selected);
          if (info.size > MAX_FILE_SIZE) {
            addLog(`GÜVENLİK İHLALİ: Dosya boyutu çok büyük, sınır 100MB! (${(info.size / 1024 / 1024).toFixed(2)} MB)`);
            return;
          }
        } catch {
          // Proceed to readFile if stat is unavailable in current FS scope
        }

        addLog(`Dosya okunuyor: ${fileName}`);
        const fileData = await readFile(selected);
        if (!isMountedRef.current) return;

        if (fileData.byteLength > MAX_FILE_SIZE) {
          addLog(`GÜVENLİK İHLALİ: Dosya boyutu çok büyük, sınır 100MB! (${(fileData.byteLength / 1024 / 1024).toFixed(2)} MB)`);
          return;
        }

        // 1. Meta Veri Gönder
        const meta = { type: 'file-meta', name: fileName, size: fileData.byteLength };
        dataChannel.current.send(JSON.stringify(meta));

        // 2. CHUNKING - Zero-copy subarray ile gönder
        const CHUNK_SIZE = 64 * 1024;
        let offset = 0;
        addLog(`Transfer başlatılıyor...`);

        const sendChunks = async () => {
          while (offset < fileData.byteLength) {
            if (!isMountedRef.current) break;
            const channel = dataChannel.current;
            if (!channel || channel.readyState !== 'open') {
              addLog('Bağlantı koptu, transfer iptal ediliyor.');
              break;
            }

            const chunk = fileData.subarray(offset, offset + CHUNK_SIZE);
            channel.send(chunk);
            offset += CHUNK_SIZE;

            if (channel.bufferedAmount > 2 * 1024 * 1024) {
              await waitForBufferDrain(channel);
              if (!isMountedRef.current || !dataChannel.current || dataChannel.current.readyState !== 'open') {
                addLog('Bağlantı koptu, transfer iptal ediliyor.');
                break;
              }
            }
          }
          if (isMountedRef.current && offset >= fileData.byteLength) {
            addLog(`Transfer başarıyla tamamlandı: ${fileName}`);
          }
        };

        sendChunks().catch((err) => {
          addLog(`Transfer sırasında hata: ${err}`);
        });
      }
    } catch (err) {
      addLog(`Dosya okuma veya gönderme hatası: ${err}`);
    }
  };

  const handleSaveFile = async () => {
    if (!receivedFile || !receivedFile.data) return;
    try {
      const filePath = await save({
        defaultPath: receivedFile.name,
      });

      if (filePath) {
        await writeFile(filePath, receivedFile.data);
        addLog(`Güvenli indirme başarılı: ${filePath}`);
        setReceivedFile(null);
      }
    } catch (error) {
      addLog(`İndirme Hatası: ${error}`);
    }
  };

  return (
    <div className="flex-col" style={{ width: '100%', maxWidth: '800px', margin: '0 auto', padding: 'var(--space-6)', overflowY: 'auto' }}>
      <h1 style={{ display: 'flex', alignItems: 'center', gap: '10px', fontSize: '2rem' }}>
        <Share2 size={32} color="var(--brand-main)" />
        P2P Secure Share (WebRTC)
      </h1>
      <p style={{ color: 'var(--text-muted)', marginBottom: 'var(--space-8)' }}>
        Cihazlar arası uçtan uca şifreli ve güvenli dosya transferi.
      </p>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 'var(--space-6)', marginBottom: 'var(--space-8)' }}>

        {/* Oda Oluştur Kartı */}
        <div style={{ backgroundColor: 'var(--bg-panel)', padding: 'var(--space-6)', borderRadius: 'var(--radius-lg)', border: '1px solid var(--border-subtle)' }}>
          <h3 style={{ marginTop: 0, display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Monitor size={20} /> Gönderici Ol
          </h3>
          <p className="text-sm text-muted">Dosya göndermek için yeni bir güvenli tünel başlatın.</p>

          {connectionId ? (
            <div style={{ marginTop: 'var(--space-4)', padding: 'var(--space-4)', backgroundColor: 'var(--bg-app)', borderRadius: 'var(--radius-md)', textAlign: 'center' }}>
              <div style={{ fontSize: '2rem', fontWeight: 'bold', letterSpacing: '4px', color: 'var(--brand-main)' }}>{connectionId}</div>
              <button className="btn btn-secondary btn-sm" style={{ marginTop: 'var(--space-2)' }} onClick={() => navigator.clipboard.writeText(connectionId)}>
                <Copy size={14} /> Kodu Kopyala
              </button>
              {status === 'Bağlandı' && (
                <div style={{ marginTop: 'var(--space-4)' }}>
                  <button className="btn btn-primary" style={{ width: '100%' }} onClick={handleSelectAndSendFile}>
                    Dosya Seç ve Gönder
                  </button>
                </div>
              )}
            </div>
          ) : (
            <button className="btn btn-primary" style={{ width: '100%', marginTop: 'var(--space-4)' }} onClick={handleCreateConnection} disabled={status !== 'Boşta'}>
              Bağlantı Odası Oluştur
            </button>
          )}
        </div>

        {/* Odaya Katıl Kartı */}
        <div style={{ backgroundColor: 'var(--bg-panel)', padding: 'var(--space-6)', borderRadius: 'var(--radius-lg)', border: '1px solid var(--border-subtle)' }}>
          <h3 style={{ marginTop: 0, display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Smartphone size={20} /> Alıcı Ol
          </h3>
          <p className="text-sm text-muted">Size verilen 6 haneli kod ile güvenli tünele katılın.</p>

          <div style={{ display: 'flex', gap: '8px', marginTop: 'var(--space-4)' }}>
            <input
              type="text"
              className="form-input"
              placeholder="Oda Kodunu Girin (örn: A1B2C3)"
              value={peerId}
              onChange={(e) => setPeerId(e.target.value.toUpperCase())}
              maxLength={6}
              disabled={status !== 'Boşta'}
            />
            <button className="btn btn-secondary" onClick={handleJoinConnection} disabled={status !== 'Boşta' || peerId.length < 5}>
              Katıl
            </button>
          </div>
        </div>

      </div>

      {/* Durum Göstergeleri */}
      <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: 'var(--space-6)' }}>
        <div style={{
          width: '12px', height: '12px', borderRadius: '50%',
          backgroundColor: status === 'Bağlandı' ? 'var(--success)' : status === 'Bağlanıyor' ? 'var(--warning)' : 'var(--text-muted)'
        }}></div>
        <span style={{ fontWeight: '500' }}>Durum: {status}</span>
      </div>

      {/* Dosya Alma Alanı */}
      {receivedFile && receivedFile.data && (
        <div style={{ padding: 'var(--space-4)', backgroundColor: 'var(--success, #10b981)', color: 'white', borderRadius: 'var(--radius-md)', marginBottom: 'var(--space-6)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <CheckCircle2 />
            <div>
              <strong>{receivedFile.name}</strong> başarıyla alındı ve güvenlikten geçti. <br />
              <small>{(receivedFile.size / 1024 / 1024).toFixed(2)} MB</small>
            </div>
          </div>
          <button className="btn" style={{ backgroundColor: 'white', color: 'var(--success, #10b981)' }} onClick={handleSaveFile}>
            Cihaza Kaydet
          </button>
        </div>
      )}

      {/* Log Ekranı */}
      <div
        className="share-log-panel"
        style={{
          backgroundColor: 'black',
          color: '#00ff00',
          padding: 'var(--space-4)',
          borderRadius: 'var(--radius-md)',
          fontFamily: 'monospace',
          fontSize: '0.85rem',
          height: '200px',
          minHeight: '120px',
          maxHeight: '520px',
          resize: 'vertical',
          overflowY: 'auto',
          flexShrink: 0,
        }}
      >
        <div style={{ color: 'white', borderBottom: '1px solid #333', paddingBottom: '4px', marginBottom: '8px', display: 'flex', justifyContent: 'space-between' }}>
          <span><ShieldAlert size={14} style={{ display: 'inline', marginRight: '4px' }} /> Güvenlik Duvarı Aktif - WebRTC Tüneli İzleniyor</span>
          <span style={{ cursor: 'pointer', opacity: 0.7 }} onClick={() => setLogs([])}><Trash2 size={14} /> Temizle</span>
        </div>
        {logs.length === 0 ? <span style={{ opacity: 0.5 }}>Bekleniyor...</span> : logs.map((log, i) => <div key={`${i}-${log.slice(0, 12)}`}>{log}</div>)}
      </div>

    </div>
  );
});
