-- ============================================================
-- IndiaMART AI Assistant (IMAS) - Sample Seed Data
-- 5 Categories, 3 Plans, 33 Suppliers, 20 Requirements
-- Industrial Machinery has 9 suppliers so the 7-accept "closed" rule can be demonstrated.
-- All email addresses use example.com (reserved) so no real person is ever emailed.
-- ============================================================


-- 1. Categories (5 categories)
INSERT INTO categories (category_id, category_name) VALUES
(1, 'Industrial Machinery'),
(2, 'Electrical & Electronics'),
(3, 'Building & Construction'),
(4, 'Packaging & Paper'),
(5, 'Chemicals & Solvents');

-- 2. Membership Plans (3 plans; lower priority = higher rank)
INSERT INTO membership_plans (plan_id, plan_name, priority) VALUES
(1, 'Leading Supplier', 1),
(2, 'Star Supplier', 2),
(3, 'Basic Free', 3);

-- 3. Suppliers (33 suppliers across categories, plans, cities)
INSERT INTO suppliers (first_name, last_name, email, phone, company, category_id, plan_id, city, about, products, min_order_quantity, website, status) VALUES
('Rajesh', 'Sharma', 'rajesh@sharmamachinery.example.com', '9811001101', 'Sharma Heavy Machinery Pvt Ltd', 1, 1, 'Delhi', 'Leading manufacturer of CNC lathes and hydraulic presses since 2005.', 'CNC Lathe Machine, Hydraulic Press, Milling Machine', 1, 'https://sharmamachinery.in', 'active'),
('Amit', 'Patel', 'amit@patelengg.example.com', '9825002202', 'Patel Engineering Works', 1, 2, 'Ahmedabad', 'Precision industrial machinery and spare parts supplier.', 'Lathe Machine, Drilling Machine, Gear Box', 2, 'https://patelengg.com', 'active'),
('Suresh', 'Verma', 'suresh@vermaindustries.example.com', '9811003303', 'Verma Industrial Solutions', 1, 3, 'Delhi', 'Affordable workshop machinery for SMEs.', 'Bench Grinder, Welding Machine, Air Compressor', 5, 'https://vermaindustries.in', 'active'),
('Vikram', 'Singh', 'vikram@singhmachines.example.com', '9820004404', 'Singh Machines & Tools', 1, 1, 'Mumbai', 'ISO certified industrial automation and packaging machinery.', 'Conveyor Belt, Hydraulic Press, Packing Machine', 1, 'https://singhmachines.com', 'active'),
('Manoj', 'Kulkarni', 'manoj@kulkarnitech.example.com', '9823005505', 'Kulkarni Tech Machinery', 1, 2, 'Pune', 'Specialists in sheet metal bending and cutting machines.', 'Shearing Machine, Press Brake, Power Press', 1, 'https://kulkarnitech.in', 'active'),
('Deepak', 'Agarwal', 'deepak@agarwalmachines.example.com', '9830006606', 'Agarwal Machine Tools', 1, 3, 'Kolkata', 'Serving eastern India with quality workshop tools.', 'Lathe Machine, Drill Press', 3, 'https://agarwalmachines.com', 'inactive'),
('Harpreet', 'Gill', 'harpreet@gillmachinetools.example.com', '9811031212', 'Gill Machine Tools', 1, 2, 'Delhi', 'CNC routers, laser cutters and hydraulic presses for small factories.', 'CNC Router, Laser Cutting Machine, Hydraulic Press', 1, 'https://gillmachinetools.example.com', 'active'),
('Farhan', 'Qureshi', 'farhan@qureshiengg.example.com', '9820032323', 'Qureshi Engineering Co', 1, 1, 'Mumbai', 'Heavy fabrication machinery and power presses since 1998.', 'Power Press, Hydraulic Press, Pipe Bending Machine', 1, 'https://qureshiengg.example.com', 'active'),
('Lakshmi', 'Narayanan', 'lakshmi@narayananmachines.example.com', '9840033434', 'Narayanan Machines', 1, 3, 'Chennai', 'Lathe and milling machines with installation support across South India.', 'Lathe Machine, Milling Machine, Surface Grinder', 1, 'https://narayananmachines.example.com', 'active'),

('Neha', 'Gupta', 'neha@guptaelectricals.example.com', '9811007707', 'Gupta Electricals & Switchgear', 2, 1, 'Delhi', 'Authorized distributor of industrial switchgear and transformers.', 'MCB, Distribution Transformer, Control Panel', 10, 'https://guptaelectricals.in', 'active'),
('Rohan', 'Desai', 'rohan@desaipower.example.com', '9820008808', 'Desai Power Systems', 2, 1, 'Mumbai', 'Solar inverters, UPS systems, and industrial batteries.', 'Solar Inverter, Online UPS, Lithium Battery', 5, 'https://desaipower.com', 'active'),
('Kiran', 'Nair', 'kiran@nairelectronics.example.com', '9845009909', 'Nair Electronics Hub', 2, 2, 'Bangalore', 'PCB assembly, sensors, and industrial IoT modules.', 'Proximity Sensor, PLC Controller, LED Driver', 20, 'https://nairelectronics.in', 'active'),
('Anil', 'Joshi', 'anil@joshicables.example.com', '9823010101', 'Joshi Wires & Cables', 2, 2, 'Pune', 'ISI marked copper cables and armored power cables.', 'Armored Cable, Copper Wire, Control Cable', 100, 'https://joshicables.com', 'active'),
('Pooja', 'Mehta', 'pooja@mehtalighting.example.com', '9825011212', 'Mehta LED & Lighting', 2, 3, 'Ahmedabad', 'Commercial and street LED lighting solutions.', 'LED Street Light, Flood Light, High Bay Light', 25, 'https://mehtalighting.in', 'active'),
('Sanjay', 'Rao', 'sanjay@raoswitchgear.example.com', '9840012323', 'Rao Switchgear Pvt Ltd', 2, 3, 'Chennai', 'Electrical panels and motor starters.', 'DOL Starter, VFD Drive, Relay Panel', 5, 'https://raoswitchgear.com', 'active'),

('Ramesh', 'Bansal', 'ramesh@bansalsteel.example.com', '9811013434', 'Bansal Steel & Cement', 3, 1, 'Delhi', 'Wholesale TMT bars, structural steel, and cement.', 'TMT Steel Bar, MS Angle, Portland Cement', 50, 'https://bansalsteel.in', 'active'),
('Prakash', 'Reddy', 'prakash@reddytiles.example.com', '9849014545', 'Reddy Granites & Tiles', 3, 1, 'Hyderabad', 'Direct quarry supplier of granite slabs and vitrified tiles.', 'Granite Slab, Vitrified Tile, Marble', 100, 'https://reddytiles.com', 'active'),
('Gaurav', 'Malhotra', 'gaurav@malhotraconstruction.example.com', '9820015656', 'Malhotra Building Materials', 3, 2, 'Mumbai', 'Waterproofing chemicals,AAC blocks, and RMC.', 'AAC Block, Waterproofing Compound, Ready Mix Concrete', 200, 'https://malhotraconstruction.in', 'active'),
('Harish', 'Chauhan', 'harish@chauhanpipes.example.com', '9823016767', 'Chauhan Pipes & Fittings', 3, 2, 'Pune', 'UPVC, CPVC, and HDPE pipes for plumbing and agriculture.', 'UPVC Pipe, CPVC Pipe, HDPE Pipe', 50, 'https://chauhanpipes.com', 'active'),
('tarun', 'Kapoor', 'tarun@kapoorhardware.example.com', '9814017878', 'Kapoor Architectural Hardware', 3, 3, 'Chandigarh', 'Door locks, hinges, and glass fittings.', 'Mortise Lock, SS Hinge, Glass Patch Fitting', 30, 'https://kapoorhardware.in', 'active'),
('Vivek', 'Tiwari', 'vivek@tiwaribricks.example.com', '9839018989', 'Tiwari Bricks & Sand', 3, 3, 'Lucknow', 'Red clay bricks and river sand supplier.', 'Red Brick, Fly Ash Brick', 1000, 'https://tiwaribricks.com', 'inactive'),

('Sneha', 'Kulkarni', 'sneha@kulkarnipack.example.com', '9820019090', 'Kulkarni Packaging Solutions', 4, 1, 'Mumbai', 'Custom corrugated boxes andprinted mono cartons.', 'Corrugated Box, Mono Carton, Kraft Paper', 500, 'https://kulkarnipack.in', 'active'),
('Nitin', 'Jain', 'nitin@jainpacks.example.com', '9811020101', 'Jain Polybags & Films', 4, 1, 'Delhi', 'BOPP tapes, stretch films, and LDPE bags.', 'BOPP Tape, Stretch Film, LDPE Polybag', 100, 'https://jainpacks.com', 'active'),
('Arjun', 'Menon', 'arjun@menonpaper.example.com', '9845021212', 'Menon Paper Mills', 4, 2, 'Bangalore', 'Eco-friendly kraft paper rolls and paper bags.', 'Kraft Paper Roll, Paper Carry Bag, Tissue Paper', 200, 'https://menonpaper.in', 'active'),
('Kavita', 'Shah', 'kavita@shahcartons.example.com', '9825022323', 'Shah Cartons & Labels', 4, 2, 'Ahmedabad', 'Barcode labels, adhesive stickers, and shipping boxes.', 'Barcode Label, Thermal Roll, Shipping Box', 1000, 'https://shahcartons.com', 'active'),
('Alok', 'Mishra', 'alok@mishrapackaging.example.com', '9830023434', 'Mishra Bubble Wrap & Foam', 4, 3, 'Kolkata', 'Protective packaging: bubble wrap and EPE foam sheets.', 'Bubble Wrap Roll, EPE Foam Sheet', 50, 'https://mishrapackaging.in', 'active'),
('Ritu', 'Saxena', 'ritu@saxenapack.example.com', '9829024545', 'Saxena Jute & Paper Bags', 4, 3, 'Jaipur', 'Promotional jute bags and paper pouches.', 'Jute Bag, Standup Pouch', 250, 'https://saxenapack.in', 'active'),

('Dr. Arvind', 'Iyer', 'arvind@iyerchemicals.example.com', '9840025656', 'Iyer Industrial Chemicals', 5, 1, 'Chennai', 'Bulk supplier of industrial acids, solvents, and lab reagents.', 'Sulfuric Acid, Isopropyl Alcohol, Caustic Soda', 50, 'https://iyerchemicals.in', 'active'),
('Meera', 'Deshmukh', 'meera@deshmukhchem.example.com', '9820026767', 'Deshmukh Solvents Pvt Ltd', 5, 1, 'Mumbai', 'Pharmaceutical grade solvents and excipients.', 'Acetone, Methanol, Ethanol', 100, 'https://deshmukhchem.com', 'active'),
('Pankaj', 'Soni', 'pankaj@sonichem.example.com', '9825027878', 'Soni Dyes & Pigments', 5, 2, 'Ahmedabad', 'Textile dyes, organic pigments, and food colors.', 'Reactive Dye, Titanium Dioxide, Organic Pigment', 25, 'https://sonichem.in', 'active'),
('Ashish', 'Bhatt', 'ashish@bhattadhesives.example.com', '9811028989', 'Bhatt Adhesives & Resins', 5, 2, 'Delhi', 'Industrial epoxy resins and woodworking adhesives.', 'Epoxy Resin, PVA Glue, Silicone Sealant', 20, 'https://bhattadhesives.com', 'active'),
('Swati', 'Kamble', 'swati@kambleagrochem.example.com', '9823029090', 'Kamble Agro Chemicals', 5, 3, 'Pune', 'Bio-fertilizers and water treatment chemicals.', 'Alum, Chlorine Tablet, Humic Acid', 50, 'https://kambleagrochem.in', 'active'),
('Mohit', 'Garg', 'mohit@gargsolvents.example.com', '9814030101', 'Garg Paints & Thinners', 5, 3, 'Chandigarh', 'NC thinner, turpentine oil, and industrial primers.', 'NC Thinner, Epoxy Primer', 40, 'https://gargsolvents.in', 'active');

-- 4. Requirements (20 requirements)
INSERT INTO requirements (buyer_name, email, phone, product_needed, quantity, city, category_id) VALUES
('Karan Malhotra', 'karan.m@gmail.example.com', '9911223301', 'Hydraulic Press Machine 50 Ton', 2, 'Delhi', 1),
('Priya Nair', 'priya.nair@techcorp.example.com', '9911223302', 'CNC Lathe Machine', 1, 'Mumbai', 1),
('Siddharth Rao', 'sid.rao@buildit.example.com', '9911223303', 'Power Press 20 Ton', 3, 'Pune', 1),
('Ananya Sen', 'ananya@senworks.example.com', '9911223304', 'Air Compressor 5HP', 4, 'Ahmedabad', 1),

('Rahul Verma', 'rahul.v@energysol.example.com', '9911223305', 'Distribution Transformer 100kVA', 2, 'Delhi', 2),
('Divya Krishnan', 'divya@kpower.example.com', '9911223306', 'Solar Inverter 10kW', 5, 'Mumbai', 2),
('Vikash Kumar', 'vikash@iotlabs.example.com', '9911223307', 'PLC Controller', 15, 'Bangalore', 2),
('Nisha Patel', 'nisha@patelinfra.example.com', '9911223308', 'Armored Copper Cable 4 Core', 500, 'Pune', 2),

('Alok Singh', 'alok.s@singhbuilders.example.com', '9911223309', 'TMT Steel Bar 12mm', 1000, 'Delhi', 3),
('Sunita Reddy', 'sunita@reddyhomes.example.com', '9911223310', 'Black Galaxy Granite Slab', 300, 'Hyderabad', 3),
('Manish Tiwari', 'manish@tiwariconst.example.com', '9911223311', 'UPVC Plumbing Pipes 4 inch', 200, 'Pune', 3),
('Rakesh Mehta', 'rakesh@mehtaprojects.example.com', '9911223312', 'AAC Blocks 6 inch', 2000, 'Mumbai', 3),

('Pooja Kulkarni', 'pooja.k@freshfoods.example.com', '9911223313', '5-Ply Corrugated Boxes', 2000, 'Mumbai', 4),
('Devendra Jain', 'dev@jainmart.example.com', '9911223314', 'BOPP Packing Tape 2 inch', 500, 'Delhi', 4),
('Shruti Iyer', 'shruti@iyerretail.example.com', '9911223315', 'Kraft Paper Carry Bags', 1500, 'Bangalore', 4),
('Gautam Shah', 'gautam@shahpharma.example.com', '9911223316', 'Barcode Adhesive Labels', 5000, 'Ahmedabad', 4),

('Nikhil Deshmukh', 'nikhil@deshmukhpharma.example.com', '9911223317', 'Isopropyl Alcohol 99%', 200, 'Chennai', 5),
('Aarti Sharma', 'aarti@sharmalab.example.com', '9911223318', 'Acetone Industrial Grade', 150, 'Mumbai', 5),
('Varun Soni', 'varun@sonitextiles.example.com', '9911223319', 'Reactive Textile Dyes', 50, 'Ahmedabad', 5),
('Komal Bhatt', 'komal@bhattfurniture.example.com', '9911223320', 'Epoxy Resin Clear', 40, 'Delhi', 5);

-- 5. Initial Rules & Skills
INSERT INTO rules (rule_name, rule_text, is_active, version) VALUES
('Protect Supplier Contact Info', 'Never share a supplier phone number or email address with a buyer.', TRUE, 1),
('No Hallucinated Data', 'Never invent a supplier, price, or phone number. Only recommend real suppliers from the database.', TRUE, 1),
('Confirm Before Saving', 'Always show a summary and ask for explicit confirmation before saving a buyer requirement, updating a supplier listing, or sending a quote.', TRUE, 1);

INSERT INTO skills (skill_name, trigger_keywords, steps_text, is_active, version) VALUES
('How to Add a New Product', 'add product, new product, list product, update products', '1. Log in to your Supplier Portal.\n2. Open Supplier Chat.\n3. Tell the assistant the new product name you want to add.\n4. Review the before/after preview and click Confirm to save.', TRUE, 1),
('How to Post a Requirement', 'post requirement, buy, need product, quote', '1. Share the product name, quantity, city, and category.\n2. Provide your name, email, and phone number.\n3. Review the requirement summary.\n4. Click Confirm to submit and receive your Requirement ID.', TRUE, 1);
