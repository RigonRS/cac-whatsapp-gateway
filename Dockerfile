FROM node:20-bookworm-slim

# Ferramentas para compilar o better-sqlite3, caso não haja binário pronto,
# o Python + pdfplumber do extrator de documentos (extrator/extrair_documentos.py)
# o Tesseract (OCR em português) para os PDFs sem texto (escaneados/impressos)
# e o reportlab, com a letra Liberation (igual à Arial), para os documentos emitidos pela Aria.
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 python3-pip make g++ git ca-certificates tesseract-ocr tesseract-ocr-por fonts-liberation \
    && rm -rf /var/lib/apt/lists/* \
    && pip3 install --no-cache-dir --break-system-packages pdfplumber==0.11.10 edge-tts==7.3.1 reportlab==4.4.10

WORKDIR /app

COPY package.json ./
RUN npm install --omit=dev

COPY . .
RUN mkdir -p data

EXPOSE 3000
CMD ["node", "server.js"]
