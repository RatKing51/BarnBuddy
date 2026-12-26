import api from "./axios";

export const getHerdsForUser = () =>
  api.get("/herds");

export const createHerd = (data) =>
  api.post("/herds", data);

export const updateHerd = (id, data) =>
  api.put(`/herds/${id}`, data);

export const deleteHerd = (id, version) =>
  api.delete(`/herds/${id}`, { data: { record_version: version } });
