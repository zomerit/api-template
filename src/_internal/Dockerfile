# Use an official Node.js runtime as the base image
FROM node:24-alpine

# Update and install OpenSSL, curl and other necessary packages
RUN apk update && apk upgrade && apk add --no-cache openssl curl

# Set the working directory in the container
WORKDIR /usr/app

# Copy package.json and package-lock.json. Current directory is project root.
COPY package*.json ./

# Copy only the API package.json (workspace)
COPY api/package.json ./api/

# Install dependencies and clean up dev dependencies. The root `prepare` (husky) is a dev hook whose
# tool a production install leaves out, so it is dropped first.
RUN npm pkg delete scripts.prepare && npm ci --workspace api --only=production --no-audit --no-fund --unsafe-perm

# Copy the source code into the container
COPY api/dist ./api/dist

# Expose the port the app runs on
EXPOSE 3400

# Define the command to run the app
CMD ["node", "api/dist/index.js"]