import os
import time
import json
import base64
import random
import datetime
import traceback
from datetime import timedelta, timezone
from zoneinfo import ZoneInfo

import requests
import gspread
import redis
from bs4 import BeautifulSoup

from google.auth.transport.requests import Request
from google.oauth2.credentials import Credentials
from google.oauth2.service_account import Credentials as ServiceAccountCredentials
from google_auth_oauthlib.flow import InstalledAppFlow
from googleapiclient.discovery import build
from googleapiclient.errors import HttpError

from taskforce.monitor import processar_taskforce
from taskforce.parser import linha_e_task_force, normalizar_chave
from taskforce.store import TaskForceStore

# --- Configurações Gerais ---
SCOPES = ['https://www.googleapis.com/auth/gmail.readonly']
CREDENTIALS_FILE = 'credentials.json'
TOKEN_FILE = 'token.json'

# --- Configurações Redis ---
REDIS_URL = os.getenv('REDIS_URL', 'redis://spots_redis:6379/0')
redis_client = redis.Redis.from_url(REDIS_URL, decode_responses=True)
taskforce_store = TaskForceStore(redis_client)

# --- Configurações Google Sheets ---
SHEETS_CREDS_PATH = "credentials_sheets.json"
SPREADSHEET_ID = "18a1S-ITSS6VATOCoJRZDx02pivQB6DZeNfi7SW-BKH8"
WORKSHEET_NAME = "DIMENSIONAMENTO_V2_2026"
STATUS_ROTA_ATIVA = "ATIVA"
SHEETS_SCOPES = [
    'https://www.googleapis.com/auth/spreadsheets',
    'https://www.googleapis.com/auth/drive'
]

# --- Configurações Evolution API (WhatsApp) ---
# Aqui você pode usar uma variável de ambiente para apontar para a máquina onde a Evolution está rodando
EVOLUTION_API_URL = os.getenv("EVOLUTION_API_URL", "http://COLOQUE_O_IP_DA_EVOLUTION_AQUI:8080")
EVOLUTION_INSTANCE = os.getenv("EVOLUTION_INSTANCE", "Interno")
EVOLUTION_API_KEY = os.getenv("EVOLUTION_API_KEY", "")
DESTINATION_NUMBER = "120363421560093254@g.us"

# --- Filtros de E-mail ---
REMETENTE_PROCURADO = "operacao@3zx.com.br"
ASSUNTO_PROCURADO = "ATENÇÃO: a sua transportadora tem uma viagem de leilão com a Shopee"
MINUTOS_PARA_FILTRAR = 600
FILTRO_DE_TEMPO_API = "3d"


def obter_origens_do_redis():
    """Busca as origens atualizadas direto do Redis"""
    try:
        origens = redis_client.lrange('spots:origens', 0, -1)
        return origens if origens else []
    except redis.RedisError as e:
        print(f"Erro ao ler origens do Redis: {e}")
        return []

def email_ja_processado(msg_id):
    """Verifica de forma extremamente rápida se o ID do e-mail está no Redis (O(1))"""
    try:
        return redis_client.sismember('spots:processed_emails', msg_id)
    except redis.RedisError:
        return False

def salvar_email_no_redis(msg_id, msg_date, subject, viagem, numero, origem, destino, eta, veiculo):
    """Salva os dados extraídos do e-mail no Redis"""
    try:
        pipeline = redis_client.pipeline()
        pipeline.sadd('spots:processed_emails', msg_id)
        chave_email = f"spots:email:{msg_id}"
        pipeline.hset(chave_email, mapping={
            'hora_recebida': msg_date.isoformat(),
            'assunto': subject,
            'nome_viagem': viagem,
            'numero_viagem': numero,
            'estacao_partida': origem,
            'estacao_chegada': destino,
            'eta_origem': eta,
            'veiculo': veiculo
        })
        pipeline.execute()
        return True
    except redis.RedisError as e:
        print(f"❌ ERRO REDIS ao inserir {msg_id}: {e}")
        return False

def get_full_email_body(payload):
    body_data_plain = None
    body_data_html = None
    
    if 'parts' in payload:
        for part in payload['parts']:
            mimeType = part.get('mimeType')
            if mimeType == 'text/plain' and 'data' in part['body']:
                body_data_plain = part['body']['data']
                break 
            elif mimeType == 'text/html' and 'data' in part['body']:
                body_data_html = part['body']['data'] 
    elif 'data' in payload['body']:
        if payload.get('mimeType') == 'text/plain':
            body_data_plain = payload['body']['data']
        elif payload.get('mimeType') == 'text/html':
            body_data_html = payload['body']['data']
        else:
            body_data_plain = payload['body']['data']

    body_to_decode = body_data_html if body_data_html else body_data_plain

    if body_to_decode:
        dados_descodificados = base64.urlsafe_b64decode(body_to_decode.encode('ASCII'))
        return dados_descodificados.decode('utf-8')
    return None

def extrair_dados_spot_leilao(corpo_do_email_html):
    """Extrai o spot regular da tabela de 6 colunas, ignorando linhas Task Force."""
    soup = BeautifulSoup(corpo_do_email_html, 'html.parser')
    tabela = soup.find('table')
    if not tabela:
        return None

    linhas = tabela.find_all('tr')
    if len(linhas) <= 1:
        return None

    cabecalhos = [c.get_text(" ", strip=True) for c in linhas[0].find_all(['th', 'td'])]
    celulas = linhas[1].find_all('td')
    if len(celulas) != 6:
        return None

    valores = [c.get_text(" ", strip=True) for c in celulas]
    if linha_e_task_force(cabecalhos, valores):
        return None

    origem = valores[2].split("]")[1].strip() if "]" in valores[2] else valores[2]
    destino = valores[3].split("]")[1].strip() if "]" in valores[3] else valores[3]

    return {
        'nome_viagem': valores[0].strip(),
        'numero_viagem': valores[1].strip(),
        'origem': origem,
        'destino': destino,
        'eta_origem': valores[4].strip().replace("-", "/"),
        'veiculo': valores[5].strip(),
    }

def extrair_rotas_ativas(cabecalhos, linhas):
    """Extrai rotas da planilha V2 cujo STATUS DA ROTA é ATIVA."""
    indices = {}
    for indice, cabecalho in enumerate(cabecalhos or []):
        chave = normalizar_chave(cabecalho)
        if chave in ("rota", "status da rota") and chave not in indices:
            indices[chave] = indice

    if "rota" not in indices or "status da rota" not in indices:
        raise ValueError("Colunas obrigatórias 'ROTA' e 'STATUS DA ROTA' não encontradas.")

    indice_rota = indices["rota"]
    indice_status = indices["status da rota"]
    rotas = []
    for linha in linhas or []:
        if indice_rota >= len(linha) or indice_status >= len(linha):
            continue
        status = (linha[indice_status] or "").strip()
        rota = (linha[indice_rota] or "").strip()
        if not rota or normalizar_chave(status) != "ativa":
            continue
        rotas.append({"rota": rota, "status": STATUS_ROTA_ATIVA})
    return rotas


def obter_dimensionamento():
    header_row_num = 1
    try:
        print("Autenticando no Google Sheets...")
        creds_sheets = ServiceAccountCredentials.from_service_account_file(
            SHEETS_CREDS_PATH, scopes=SHEETS_SCOPES)
        client = gspread.authorize(creds_sheets)

        print(f"Abrindo planilha: {SPREADSHEET_ID} | Aba: {WORKSHEET_NAME}")
        spreadsheet = client.open_by_key(SPREADSHEET_ID)
        worksheet = spreadsheet.worksheet(WORKSHEET_NAME)
        valores = worksheet.get_all_values()
        if not valores:
            print("Aviso: aba de dimensionamento vazia.")
            return []

        rotas_com_status = extrair_rotas_ativas(valores[0], valores[header_row_num:])
        print(f"Rotas ativas encontradas: {len(rotas_com_status)}")
        return rotas_com_status

    except ValueError as e:
        print(f"Erro: {e}")
        return None
    except Exception as e:
        print(f"Erro inesperado ao obter dados do Sheets: {e}")
        return None

def envia_mensagem(mensagem):
    if not EVOLUTION_API_KEY:
        print("❌ EVOLUTION_API_KEY não configurada; mensagem não enviada.")
        return
    url_endpoint = f"{EVOLUTION_API_URL}/message/sendText/{EVOLUTION_INSTANCE}"
    payload = {
        "number": DESTINATION_NUMBER,
        "options": {"delay": 1200, "presence": "composing"},
        "text": mensagem
    }
    headers = {"Content-Type": "application/json", "apikey": EVOLUTION_API_KEY}

    print(f"Enviando mensagem para: {DESTINATION_NUMBER} via {EVOLUTION_API_URL}...")
    try:
        response = requests.post(url_endpoint, headers=headers, data=json.dumps(payload), timeout=10)
        response.raise_for_status() 
        print("✅ Mensagem enviada com sucesso!")
        return True
    except Exception as e:
        print(f"❌ Erro ao enviar mensagem Evolution API: {e}")
        return False

def main():
    try:
        redis_client.ping()
        print("✓ Conexão com Redis estabelecida.")
    except redis.ConnectionError:
        print("❌ ERRO FATAL: Não foi possível conectar ao Redis.")
        return

    while True:
        print(f"DEBUG: Início do loop. token={os.path.exists(TOKEN_FILE)}, creds={os.path.exists(CREDENTIALS_FILE)}")
        
        # --- BLOCO AUTENTICAÇÃO GMAIL ---
        creds = None
        if os.path.exists(TOKEN_FILE):
            try:
                creds = Credentials.from_authorized_user_file(TOKEN_FILE, SCOPES)
            except Exception as e:
                print(f"Erro no {TOKEN_FILE}: {e}. Removendo.")
                os.remove(TOKEN_FILE)
                creds = None

        if not creds or not creds.valid:
            if creds and creds.expired and creds.refresh_token:
                try:
                    creds.refresh(Request())
                except Exception as e:
                    print(f"Falha no refresh do token: {e}")
                    if os.path.exists(TOKEN_FILE): os.remove(TOKEN_FILE) 
                    creds = None 
            else:
                try:
                    if not os.path.exists(CREDENTIALS_FILE):
                        print(f"ERRO: '{CREDENTIALS_FILE}' não encontrado. Retry 60s...")
                        time.sleep(60)
                        continue

                    if os.environ.get('GMAIL_NO_INTERACTIVE', 'false').lower() in ['1','true','yes']:
                        print('Modo NÃO interativo ativo. Precisamos de um token.json válido.')
                        time.sleep(60)
                        continue

                    flow = InstalledAppFlow.from_client_secrets_file(CREDENTIALS_FILE, SCOPES)
                    creds = flow.run_local_server(port=0) 
                except Exception as e:
                    print(f"Erro OAuth: {e}. Retry 60s...")
                    time.sleep(60)
                    continue

            if creds:
                with open(TOKEN_FILE, 'w') as token:
                    token.write(creds.to_json())
            else:
                time.sleep(60)
                continue
        # --- FIM AUTENTICAÇÃO ---

        try:
            service = build('gmail', 'v1', credentials=creds)
        except Exception as e:
            print(f"Erro ao autenticar Gmail: {e}")
            time.sleep(60)
            continue

        try:
            resultado_taskforce = processar_taskforce(service, taskforce_store)
            if any(resultado_taskforce.values()):
                print(f"Task Force: {resultado_taskforce}")
        except HttpError as error:
            print(f'Erro de API Task Force: {error}')
            if error.resp.status in [401, 403] and os.path.exists(TOKEN_FILE):
                os.remove(TOKEN_FILE)
        except Exception:
            print("Erro ao processar Task Force:")
            traceback.print_exc()

        try:
            rotas_com_status = obter_dimensionamento()
            if rotas_com_status is None:
                time.sleep(60)
                continue

            origens_atuais = obter_origens_do_redis()
            
            agora_utc = datetime.datetime.now(timezone.utc)
            limite_de_tempo = agora_utc - timedelta(minutes=MINUTOS_PARA_FILTRAR)

            query = f"from:({REMETENTE_PROCURADO}) subject:({ASSUNTO_PROCURADO}) newer_than:{FILTRO_DE_TEMPO_API}"
            print(f"\n[{datetime.datetime.now().strftime('%H:%M:%S')}] Procurando e-mails...")
            
            response = service.users().messages().list(userId='me', q=query).execute()
            messages = response.get('messages', [])

            if messages:
                emails_novos_inseridos = 0
                for msg_summary in messages:
                    msg_id = msg_summary['id']

                    if email_ja_processado(msg_id):
                        continue 

                    try:
                        time.sleep(0.1)
                        msg = service.users().messages().get(userId='me', id=msg_id, format='full').execute()
                        msg_date = datetime.datetime.fromtimestamp(int(msg['internalDate']) / 1000.0, tz=timezone.utc)

                        if msg_date < limite_de_tempo: continue

                        subject_header = next(h['value'] for h in msg['payload']['headers'] if h['name'] == 'Subject')
                        corpo_do_email_html = get_full_email_body(msg['payload'])

                        if not corpo_do_email_html: continue

                        dados_spot = extrair_dados_spot_leilao(corpo_do_email_html)
                        if not dados_spot:
                            continue

                        nome_viagem = dados_spot['nome_viagem']
                        numero_viagem = dados_spot['numero_viagem']
                        origem = dados_spot['origem']
                        destino = dados_spot['destino']
                        eta_origem = dados_spot['eta_origem']
                        veiculo = dados_spot['veiculo']

                        regular = False
                        rota_email = (origem.strip() + " | " + destino.strip())
                        
                        for item in rotas_com_status:
                            if rota_email == item['rota'] and item['status'] == STATUS_ROTA_ATIVA:
                                regular = True
                                break
                        
                        if origem.strip() in origens_atuais:
                            regular = True
                        
                        if not regular:
                            continue

                        salvo_no_redis = salvar_email_no_redis(
                            msg_id, msg_date, subject_header, nome_viagem, 
                            numero_viagem, origem, destino, eta_origem, veiculo
                        )
                        
                        if salvo_no_redis:
                            msg_date_sp = msg_date.astimezone(ZoneInfo("America/Sao_Paulo"))
                            mensagem_formatada = (
                                f"🚨 *Novo Spot recebido* 🚨\n"
                                f"*Viagem Nº:* {numero_viagem}\n"
                                f"*Origem:* {origem}\n"
                                f"*Destino:* {destino}\n"
                                f"*ETA Origem:* {eta_origem}\n"
                                f"*Perfil:* {veiculo}\n"
                                f"`Recebido: {msg_date_sp.strftime('%d/%m/%Y %H:%M')}`\n"
                            )
                            
                            if envia_mensagem(mensagem_formatada):
                                print(f"\n--- E-MAIL {msg_id} GUARDADO NO REDIS ---")
                                emails_novos_inseridos += 1
                                
                            time.sleep(random.uniform(1, 3))

                    except HttpError as error:
                        if error.resp.status == 429: time.sleep(5)
                    except Exception as e:
                        print(f"Erro msg {msg_id}: {e}")

                if emails_novos_inseridos > 0:
                    print(f"Processamento concluído. {emails_novos_inseridos} novos spots.")

        except HttpError as error:
            print(f'Erro de API: {error}')
            if error.resp.status in [401, 403] and os.path.exists(TOKEN_FILE):
                os.remove(TOKEN_FILE)
        except Exception as e:
            traceback.print_exc()

        print("Aguardando 60 segundos antes da próxima verificação...")
        time.sleep(60)

if __name__ == '__main__':
    main()