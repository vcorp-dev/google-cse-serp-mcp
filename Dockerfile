FROM apify/actor-node:22

COPY package*.json ./

RUN npm --quiet set progress=false \
    && npm ci --omit=dev --omit=optional \
    && echo "Installed NPM packages:" \
    && npm list --depth=0

COPY . ./

CMD ["npm", "start"]
